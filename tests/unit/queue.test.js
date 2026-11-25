// Not ported: tests of the mail queue of ./queue end to end, on the memory
// queue, with templates, the audit and the decorators it is meant to go with.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryAuditSink, stateOf } = require('../../src/audit/index.js');
const {
  IdempotencyTransport,
  createMemoryIdempotencyStore,
} = require('../../src/idempotency/index.js');
const { QueueError, createQueue, createMemoryQueue } = require('../../src/queue/index.js');
const { createMemoryLoader, createTemplateRenderer } = require('../../src/templates/index.js');
const { fakeEngine } = require('../helpers/templates/fake-engine.js');
const { fakeTransport, sent } = require('../helpers/decorators/fake.js');
const { manualClock } = require('../helpers/queue/clock.js');

const templates = createTemplateRenderer({
  engine: fakeEngine(),
  loader: createMemoryLoader({
    'reset.tpl': '---\nsubject: Reset your password\n---\n<p>Open {{url}}</p>',
  }),
});

const resetJob = (extra = {}) => ({
  kind: 'template',
  template: 'reset',
  context: { url: 'https://example.com/r/1' },
  from: 'Hirevel <no-reply@example.com>',
  to: 'ada@example.com',
  idempotencyKey: 'reset:1',
  ...extra,
});

const setup = (options = {}) => {
  const clock = manualClock(Date.parse('2026-10-18T09:00:00Z'));
  const driver = createMemoryQueue({
    now: clock.now,
    sleep: clock.sleep,
    pollIntervalMilliseconds: 1000,
  });
  const audit = createMemoryAuditSink();
  const queue = createQueue({ driver, audit, now: clock.now, ...options });
  return { clock, driver, audit, queue };
};

describe('Queue', () => {
  it('should let a worker render and send a message enqueued, its states told', async (t) => {
    const { driver, audit, queue } = setup();
    const transport = fakeTransport((message) => sent(`p-${message.subject.length}`));
    const enqueued = await queue.enqueue(resetJob());
    assert.strictEqual(enqueued.duplicate, false);
    assert.match(enqueued.messageId, /@example\.com$/);
    const worker = queue.createWorker({ transport, renderer: templates, random: () => 0 });
    t.after(() => worker.close());
    await driver.drain();
    assert.strictEqual(transport.calls.length, 1);
    const { message } = transport.calls[0];
    assert.strictEqual(message.subject, 'Reset your password');
    assert.deepStrictEqual(message.content, {
      html: '<p>Open https://example.com/r/1</p>',
      text: 'Open https://example.com/r/1',
    });
    assert.strictEqual(message.messageId, enqueued.messageId);
    assert.deepStrictEqual(
      audit
        .eventsOf(enqueued.correlationId)
        .map((event) => [event.state, event.source, event.attempt]),
      [
        ['queued', 'producer', 0],
        ['rendered', 'worker', 1],
        ['submitted', 'worker', 1],
        ['accepted', 'worker', 1],
      ],
    );
    assert.strictEqual(audit.stateOf(enqueued.correlationId), 'accepted');
    assert.strictEqual(driver.get(enqueued.id).state, 'completed');
  });

  it('should send the same message enqueued twice once, and refuse another under its key', async () => {
    const { driver, audit, queue } = setup();
    const first = await queue.enqueue(resetJob());
    const again = await queue.enqueue(resetJob());
    assert.deepStrictEqual([again.id, again.duplicate], [first.id, true]);
    await assert.rejects(
      queue.enqueue(resetJob({ to: 'mallory@example.com' })),
      (error) => error instanceof QueueError && error.code === 'ALX_ERR_QUEUE_KEY_REUSED',
    );
    assert.strictEqual(audit.events.length, 1, 'a duplicate is not queued again');
    assert.strictEqual(driver.list().length, 1);
    // A driver that cannot tell a duplicate says so as undefined.
    const blind = {
      id: 'blind',
      enqueue: async (request) => ({ id: request.id, duplicate: undefined }),
      consume: () => ({ close: async () => {} }),
    };
    const unknown = await createQueue({ driver: blind }).enqueue(resetJob());
    assert.strictEqual(unknown.duplicate, undefined);
    const lenient = await createQueue({
      driver: { ...blind, enqueue: async (r) => ({ id: r.id, duplicate: true }) },
    }).enqueue(resetJob());
    assert.strictEqual(lenient.duplicate, true);
  });

  it('should retry a failure the provider asks to wait for after Retry-After', async () => {
    const { clock, driver, audit, queue } = setup();
    const answers = [
      {
        successful: false,
        errorMessages: ['429'],
        errors: [
          {
            message: '429',
            code: 'http.429',
            category: 'rate-limit',
            retryable: true,
            retryAfterMilliseconds: 60_000,
          },
        ],
        retryable: true,
      },
      sent('p-2'),
    ];
    let index = 0;
    const transport = fakeTransport(() => answers[index++]);
    const { correlationId, id } = await queue.enqueue(resetJob());
    const worker = queue.createWorker({ transport, renderer: templates, random: () => 0 });
    await driver.drain();
    assert.strictEqual(transport.calls.length, 1);
    assert.strictEqual(driver.get(id).state, 'delayed');
    clock.advance(59_999);
    driver.wake();
    await driver.drain();
    assert.strictEqual(transport.calls.length, 1, 'not before Retry-After');
    clock.advance(1);
    driver.wake();
    await driver.drain();
    await worker.close();
    assert.strictEqual(transport.calls.length, 2);
    assert.strictEqual(transport.calls[1].message.messageId, transport.calls[0].message.messageId);
    assert.deepStrictEqual(
      audit.eventsOf(correlationId).map((event) => `${event.state}#${event.attempt}`),
      [
        'queued#0',
        'rendered#1',
        'submitted#1',
        'queued#2',
        'rendered#2',
        'submitted#2',
        'accepted#2',
      ],
    );
    assert.strictEqual(stateOf(audit.eventsOf(correlationId)), 'accepted');
  });

  it('should not send again blindly after a crash during a send behind IdempotencyTransport', async () => {
    // A worker took the job and died mid-send: the job comes back, and the
    // shared store still holds its key, so the retry is of unknown delivery,
    // reconciled from the provider's events, not sent twice.
    const store = createMemoryIdempotencyStore();
    const { clock, driver, audit, queue } = setup();
    const { correlationId, id } = await queue.enqueue(resetJob());
    const hang = fakeTransport(() => new Promise(() => {}));
    const crashed = queue.createWorker({
      transport: new IdempotencyTransport(hang, { store }),
      renderer: templates,
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.strictEqual(hang.calls.length, 1);
    // The worker is gone without settling; its lease runs out.
    clock.advance(61_000);
    const inner = fakeTransport();
    const worker = createQueue({ driver, audit, now: clock.now }).createWorker({
      transport: new IdempotencyTransport(inner, { store }),
      renderer: templates,
    });
    driver.wake();
    await new Promise((resolve) => setTimeout(resolve, 20));
    await worker.close({ timeoutMilliseconds: 10 });
    await crashed.close({ timeoutMilliseconds: 10 });
    assert.strictEqual(inner.calls.length, 0, 'not sent again');
    assert.strictEqual(driver.get(id).state, 'failed');
    assert.strictEqual(stateOf(audit.eventsOf(correlationId)), 'delivery_unknown');
    assert.ok(audit.eventsOf(correlationId).some((event) => event.redelivered === true));
  });

  it('should enqueue the jobs of enqueueMany through the driver’s batch, or one by one', async () => {
    const { driver, queue } = setup();
    const results = await queue.enqueueMany([
      resetJob({ idempotencyKey: 'a' }),
      resetJob({ idempotencyKey: 'b' }),
    ]);
    assert.deepStrictEqual(
      results.map((result) => result.duplicate),
      [false, false],
    );
    assert.strictEqual(driver.list().length, 2);
    const batches = [];
    const batching = {
      id: 'batching',
      enqueue: async () => assert.fail('one by one'),
      enqueueMany: async (requests) => {
        batches.push(requests.length);
        return requests.map((request) => ({ id: request.id, duplicate: false }));
      },
      consume: () => ({ close: async () => {} }),
    };
    await createQueue({ driver: batching }).enqueueMany([
      resetJob({ idempotencyKey: 'c' }),
      resetJob({ idempotencyKey: 'd' }),
    ]);
    assert.deepStrictEqual(batches, [2]);
    const aborted = new AbortController();
    aborted.abort();
    await assert.rejects(queue.enqueueMany([], { signal: aborted.signal }), { name: 'AbortError' });
    await assert.rejects(queue.enqueue(resetJob(), { signal: aborted.signal }), {
      name: 'AbortError',
    });
  });

  it('should write the queued event in the transaction of the enqueue, and fail the enqueue on a strict sink', async (t) => {
    const contexts = [];
    const sink = { append: (event, context) => contexts.push([event.state, context?.transaction]) };
    const transactional = {
      id: 'outbox',
      transactional: true,
      enqueue: async (request, options) => ({
        id: request.id,
        duplicate: false,
        seen: options.transaction,
      }),
      consume: () => ({ close: async () => {} }),
    };
    const queue = createQueue({ driver: transactional, audit: sink });
    await queue.enqueue(resetJob(), { transaction: 'session-1' });
    assert.deepStrictEqual(contexts, [['queued', 'session-1']]);
    const broken = { append: () => Promise.reject(new Error('audit down')) };
    await assert.rejects(
      createQueue({ driver: transactional, audit: broken, auditStrict: true }).enqueue(resetJob()),
      /audit down/,
    );
    const warnings = [];
    const listener = (warning) => warnings.push(warning.code);
    process.on('warning', listener);
    t.after(() => process.off('warning', listener));
    await createQueue({ driver: transactional, audit: broken }).enqueue(resetJob());
    await new Promise(setImmediate);
    assert.ok(warnings.includes('MAILER_AUDIT_FAILED'));
  });

  it('should tell a sink that fails to the logger of the queue, and nothing with logger: false', async (t) => {
    const warned = [];
    t.mock.method(process, 'emitWarning', (_text, options) => warned.push(options?.code));
    const records = [];
    const logger = { warn: (record, message) => records.push([record.code, message]) };
    const broken = { append: () => Promise.reject(new Error('audit down')) };
    for (const option of [false, logger]) {
      const driver = createMemoryQueue();
      const answer = await createQueue({ driver, audit: broken, logger: option }).enqueue(
        resetJob(),
      );
      assert.strictEqual(answer.duplicate, false);
      assert.strictEqual(driver.list().length, 1);
    }
    assert.deepStrictEqual(warned, []);
    assert.deepStrictEqual(records, [
      ['MAILER_AUDIT_FAILED', 'The audit sink of the queue threw: audit down'],
    ]);
  });

  it('should log the enqueues of the queue, and check its options', async () => {
    const records = [];
    const logger = {
      debug: (record, message) => records.push([message, record.jobId !== undefined]),
    };
    const { queue } = setup({ logger });
    await queue.enqueue(resetJob());
    await queue.enqueue(resetJob());
    assert.deepStrictEqual(records, [
      ['queue.enqueued', true],
      ['queue.duplicate', true],
    ]);
    assert.throws(() => createQueue(), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /needs a driver/,
    });
    assert.throws(() => createQueue({ driver: {} }), /needs a driver/);
    const driver = createMemoryQueue();
    assert.throws(() => createQueue({ driver, audit: {} }), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /must have append/,
    });
    assert.throws(() => createQueue({ driver, auditStrict: 1 }), /auditStrict/);
    // The options of its jobs reach them.
    const scoped = createQueue({ driver, namespace: 'tenant-mail', maxAttempts: 2 });
    const { id } = await scoped.enqueue(resetJob());
    assert.strictEqual(driver.get(id).maxAttempts, 2);
  });

  it('should refuse a key used before in enqueueMany only once every other job is told', async () => {
    const { driver, audit, queue } = setup();
    await queue.enqueue(resetJob({ idempotencyKey: 'taken' }));
    const batch = [
      resetJob({ idempotencyKey: 'first' }),
      resetJob({ idempotencyKey: 'taken', context: { url: 'https://example.com/other' } }),
      resetJob({ idempotencyKey: 'last' }),
    ];
    const error = await queue.enqueueMany(batch).catch((thrown) => thrown);
    assert.ok(error instanceof QueueError);
    assert.strictEqual(error.code, 'ALX_ERR_QUEUE_KEY_REUSED');
    assert.strictEqual(error.jobIds.length, 1);
    assert.deepStrictEqual(
      error.answers.map((answer) => answer.duplicate),
      [false, false],
    );
    // The jobs after the refused one were enqueued, and told to the sink.
    for (const answer of error.answers) {
      assert.strictEqual(driver.get(answer.id).state, 'waiting');
      assert.strictEqual(audit.stateOf(answer.correlationId), 'queued');
    }
  });

  it('should refuse the enqueue before the job without a transaction, when a strict sink fails', async () => {
    const broken = { append: () => Promise.reject(new Error('audit down')) };
    const { driver, queue } = setup({ audit: broken, auditStrict: true });
    await assert.rejects(queue.enqueue(resetJob()), /audit down/);
    await assert.rejects(queue.enqueueMany([resetJob({ idempotencyKey: 'b' })]), /audit down/);
    // Nothing was enqueued: a retry of the caller is not a second message.
    assert.strictEqual(driver.list().length, 0);
    // A driver that writes no transaction refuses one rather than ignore it.
    await assert.rejects(queue.enqueue(resetJob(), { transaction: {} }), {
      name: 'MailerTypeError',
      code: 'ALX_ERR_INVALID_ARGUMENT',
      message: /memory driver writes no transaction/,
    });
    await assert.rejects(queue.enqueueMany([resetJob()], { transaction: {} }), TypeError);
    // The event of a first enqueue is written before it, a duplicate's once.
    const order = [];
    const sink = createMemoryAuditSink();
    const recording = {
      append: (event) => {
        order.push(`audit:${event.state}`);
        return sink.append(event);
      },
    };
    const tracked = setup({ audit: recording });
    const enqueue = tracked.driver.enqueue;
    tracked.driver.enqueue = (request, options) => {
      order.push('enqueue');
      return enqueue(request, options);
    };
    const first = await tracked.queue.enqueue(resetJob());
    await tracked.queue.enqueue(resetJob());
    assert.deepStrictEqual(order, ['audit:queued', 'enqueue', 'audit:queued', 'enqueue']);
    assert.strictEqual(sink.eventsOf(first.correlationId).length, 1);
  });

  it('should tell the sink the batch of enqueueMany in one write where it can', async () => {
    const batches = [];
    const sink = createMemoryAuditSink();
    const batching = {
      append: (event) => sink.append(event),
      appendMany: (events, context) => {
        batches.push([events.length, context.transaction]);
        sink.appendMany(events);
      },
    };
    const { queue } = setup({ audit: batching });
    const answers = await queue.enqueueMany([
      resetJob({ idempotencyKey: 'a' }),
      resetJob({ idempotencyKey: 'b' }),
      resetJob({ idempotencyKey: 'c' }),
    ]);
    assert.deepStrictEqual(batches, [[3, undefined]]);
    assert.strictEqual(sink.stateOf(answers[2].correlationId), 'queued');
    // In the transaction of an outbox, the jobs it took are told in it, once.
    const told = [];
    const transactional = {
      id: 'outbox',
      transactional: true,
      enqueue: async (request) => ({ id: request.id, duplicate: false }),
      enqueueMany: async (requests) =>
        requests.map((request, index) => ({ id: request.id, duplicate: index === 1 })),
      consume: () => ({ close: async () => {} }),
    };
    await createQueue({
      driver: transactional,
      audit: {
        append: () => {},
        appendMany: (events, context) => told.push([events.length, context.transaction]),
      },
    }).enqueueMany(
      [
        resetJob({ idempotencyKey: 'x' }),
        resetJob({ idempotencyKey: 'y' }),
        resetJob({ idempotencyKey: 'z' }),
      ],
      { transaction: 'session' },
    );
    // The duplicate is not told again.
    assert.deepStrictEqual(told, [[2, 'session']]);
  });

  it('should check the clock of a queue when the queue is made', () => {
    assert.throws(
      () => createQueue({ driver: createMemoryQueue(), now: 1 }),
      /now must be a function/,
    );
  });

  it('should carry the tenant of its job in an email of a job, as a message of a channel does', async (t) => {
    const { driver, queue } = setup();
    const transport = fakeTransport(() => sent('e1'));
    await queue.enqueue({
      kind: 'content',
      from: 'a@example.com',
      to: 'b@example.com',
      subject: 'Hi',
      content: { text: 'Hello' },
      tenantId: 'acme',
    });
    const worker = queue.createWorker({ transport });
    t.after(() => worker.close());
    await driver.drain();
    // Before: the tenant stayed in the job, and a rate limit per tenant saw none.
    assert.strictEqual(transport.calls[0].message.tenantId, 'acme');
  });
});
