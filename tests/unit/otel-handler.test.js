// Not ported: tests of instrumentHandler of ./otel, the span and metrics of
// each run of a job, and of the trace context a queue gives its jobs.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { instrumentHandler } = require('../../src/otel/index.js');
const { spanContextOf } = require('../../src/otel/handler.js');
const { createQueue, createMemoryQueue, parseJob } = require('../../src/queue/index.js');
const { MockMeterProvider } = require('../helpers/otel/mock-otel-providers.js');

const TRACEPARENT = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';

// A tracer that keeps the options of each span it starts.
const recordingTracer = () => {
  const spans = [];
  return {
    spans,
    getTracer: () => ({
      startSpan(name, options) {
        const span = {
          name,
          options,
          attributes: {},
          ended: false,
          setAttributes(attributes) {
            Object.assign(span.attributes, attributes);
          },
          addEvent() {},
          setStatus(status) {
            span.status = status;
          },
          end() {
            span.ended = true;
          },
        };
        spans.push(span);
        return span;
      },
    }),
  };
};

const recordsOf = (meterProvider, name) => {
  for (const record of meterProvider.getAllRecords()) {
    if (record.name === name) return record.records;
  }
  return [];
};

const jobOf = (extra = {}) => ({
  id: 'job-1',
  name: 'mail',
  data: { v: 1, trace: TRACEPARENT },
  attempt: 1,
  maxAttempts: 5,
  enqueuedAt: 1000,
  redelivered: false,
  ...extra,
});

describe('OTel handler', () => {
  it('should make a run a span linked to its producer, counted by outcome', async () => {
    const tracerProvider = recordingTracer();
    const meterProvider = new MockMeterProvider();
    let clock = 5000;
    const handler = instrumentHandler(
      async () => {
        clock += 250;
        return { type: 'ack', result: { provider: 'p' } };
      },
      { tracerProvider, meterProvider, now: () => clock },
    );
    const outcome = await handler(jobOf(), new AbortController().signal);
    assert.deepStrictEqual(outcome, { type: 'ack', result: { provider: 'p' } });
    const [span] = tracerProvider.spans;
    assert.strictEqual(span.name, 'mailer.queue.process');
    assert.strictEqual(span.options.kind, 4);
    assert.deepStrictEqual(span.options.links, [
      {
        context: {
          traceId: '0af7651916cd43dd8448eb211c80319c',
          spanId: 'b7ad6b7169203331',
          traceFlags: 1,
          isRemote: true,
        },
      },
    ]);
    assert.strictEqual(span.attributes['mailer.job.outcome'], 'ack');
    assert.deepStrictEqual(span.status, { code: 1 });
    assert.ok(span.ended);
    assert.strictEqual(span.options.attributes['mailer.channel'], 'email');
    assert.deepStrictEqual(recordsOf(meterProvider, 'mailer.queue.jobs'), [
      { value: 1, attributes: { 'mailer.job.outcome': 'ack', 'mailer.channel': 'email' } },
    ]);
    // In seconds, as the semantic conventions measure durations (milliseconds in 1.2).
    assert.deepStrictEqual(recordsOf(meterProvider, 'mailer.queue.lag'), [
      { value: 4, attributes: { 'mailer.channel': 'email' } },
    ]);
    assert.deepStrictEqual(recordsOf(meterProvider, 'mailer.queue.job.duration'), [
      { value: 0.25, attributes: { 'mailer.job.outcome': 'ack', 'mailer.channel': 'email' } },
    ]);
    assert.strictEqual(span.options.attributes['messaging.operation.type'], 'process');
  });

  it('should tell a failure, a run again and a throw', async () => {
    const tracerProvider = recordingTracer();
    const meterProvider = new MockMeterProvider();
    const failing = instrumentHandler(
      async () => ({ type: 'fail', code: 'x.rejected', reason: 'no' }),
      { tracerProvider, meterProvider },
    );
    await failing(jobOf({ redelivered: true, data: { v: 1 } }), new AbortController().signal);
    const [span] = tracerProvider.spans;
    assert.deepStrictEqual(span.status, { code: 2, message: 'x.rejected' });
    assert.deepStrictEqual(span.options.links, []);
    assert.strictEqual(recordsOf(meterProvider, 'mailer.queue.redeliveries').length, 1);
    assert.deepStrictEqual(recordsOf(meterProvider, 'mailer.queue.jobs')[0].attributes, {
      'mailer.job.outcome': 'fail',
      'mailer.channel': 'email',
      'mailer.job.code': 'x.rejected',
    });
    const throwing = instrumentHandler(
      async () => {
        throw new Error('bug');
      },
      { tracerProvider, meterProvider },
    );
    await assert.rejects(throwing(jobOf(), new AbortController().signal), /bug/);
    assert.strictEqual(tracerProvider.spans[1].status.code, 2);
    assert.ok(tracerProvider.spans[1].ended);
  });

  it('should run the handler with its span in withSpan, and let each side be off', async () => {
    const tracerProvider = recordingTracer();
    const seen = [];
    const handler = instrumentHandler(async () => ({ type: 'ack' }), {
      tracerProvider,
      metrics: false,
      withSpan: (span, run) => {
        seen.push(span.name);
        return run();
      },
    });
    await handler(jobOf(), new AbortController().signal);
    assert.deepStrictEqual(seen, ['mailer.queue.process']);
    const bare = instrumentHandler(async () => ({ type: 'release' }), {
      tracing: false,
      metrics: false,
    });
    assert.deepStrictEqual(await bare(jobOf(), new AbortController().signal), { type: 'release' });
    assert.throws(() => instrumentHandler(), {
      name: 'MailerTypeError',
      code: 'ALX_ERR_INVALID_ARGUMENT',
      message: /needs a handler/,
    });
    assert.throws(() => instrumentHandler(async () => {}), {
      name: 'MailerTypeError',
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /tracerProvider/,
    });
    assert.throws(() => instrumentHandler(async () => {}, { tracing: false }), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /meterProvider/,
    });
    assert.throws(
      () => instrumentHandler(async () => {}, { tracing: false, metrics: false, withSpan: 1 }),
      { code: 'ALX_ERR_INVALID_CONFIG', message: /withSpan/ },
    );
  });

  it('should take only a valid traceparent as a link', () => {
    assert.strictEqual(spanContextOf(undefined), undefined);
    assert.strictEqual(spanContextOf('nope'), undefined);
    assert.strictEqual(spanContextOf(TRACEPARENT.replace(/^00/, 'ff')), undefined);
    assert.strictEqual(spanContextOf(`00-${'0'.repeat(32)}-b7ad6b7169203331-01`), undefined);
    assert.strictEqual(
      spanContextOf(`00-0af7651916cd43dd8448eb211c80319c-${'0'.repeat(16)}-01`),
      undefined,
    );
    assert.strictEqual(spanContextOf(TRACEPARENT).traceFlags, 1);
  });

  it('should give each job of a queue the producer’s trace, outside its hash and signature', async () => {
    let current = TRACEPARENT;
    const key = { id: 'k', secret: 'k'.repeat(32) };
    const queue = createQueue({
      driver: createMemoryQueue(),
      signingKeys: [key],
      traceContext: () => current,
    });
    const input = {
      kind: 'content',
      subject: 's',
      content: { text: 't' },
      from: 'app@example.com',
      to: 'ada@example.com',
    };
    await queue.enqueue({ ...input, idempotencyKey: 'a' });
    current = 'not a traceparent';
    await queue.enqueue({ ...input, idempotencyKey: 'b' });
    const [traced, untraced] = queue.driver.list();
    assert.strictEqual(traced.data.trace, TRACEPARENT);
    assert.strictEqual(untraced.data.trace, undefined);
    assert.strictEqual(parseJob(traced.data, { signingKeys: [key] }).trace, TRACEPARENT);
    assert.throws(
      () => createQueue({ driver: createMemoryQueue(), traceContext: 1 }),
      /traceContext/,
    );
  });

  it('should tell a run by the channel of its job, sealed or not, and by no other value', async () => {
    const tracerProvider = recordingTracer();
    const meterProvider = new MockMeterProvider();
    const handler = instrumentHandler(async () => ({ type: 'ack' }), {
      tracerProvider,
      meterProvider,
    });
    const signal = new AbortController().signal;
    // Before: a run had no channel, so the jobs of SMS and of email were one count.
    await handler(jobOf({ name: 'sms', data: { v: 2, channel: 'sms' } }), signal);
    await handler(jobOf({ name: 'telegram', data: { v: 2, enc: 'sealed' } }), signal);
    await handler(jobOf({ name: 'mail', data: { v: 1, enc: 'sealed' } }), signal);
    await handler(jobOf({ name: 'pager', data: { v: 2, channel: 'pager' } }), signal);
    await handler(jobOf({ name: 'other', data: 'text' }), signal);
    assert.deepStrictEqual(
      tracerProvider.spans.map((span) => span.options.attributes['mailer.channel']),
      ['sms', 'telegram', 'email', undefined, undefined],
    );
    assert.deepStrictEqual(
      recordsOf(meterProvider, 'mailer.queue.jobs').map((record) => record.attributes),
      [
        { 'mailer.job.outcome': 'ack', 'mailer.channel': 'sms' },
        { 'mailer.job.outcome': 'ack', 'mailer.channel': 'telegram' },
        { 'mailer.job.outcome': 'ack', 'mailer.channel': 'email' },
        { 'mailer.job.outcome': 'ack' },
        { 'mailer.job.outcome': 'ack' },
      ],
    );
  });
});

describe('instrumentHandler with instruments that throw', () => {
  const throwing = () => {
    throw new Error('exporter down');
  };
  const instrument = { add: throwing, record: throwing };
  const breaking = {
    tracerProvider: { getTracer: () => ({ startSpan: throwing }) },
    meterProvider: {
      getMeter: () => ({ createCounter: () => instrument, createHistogram: () => instrument }),
    },
  };
  const job = { id: 'j1', attempt: 1, redelivered: true, enqueuedAt: 1, data: {} };

  it('should give the outcome of the run, never a throw the driver would retry', async () => {
    const records = [];
    const logger = { warn: (properties, text) => records.push({ ...properties, text }) };
    const handler = instrumentHandler(async () => ({ type: 'ack' }), { ...breaking, logger });
    assert.deepStrictEqual(await handler(job, new AbortController().signal), { type: 'ack' });
    assert.ok(records.length > 0);
    assert.strictEqual(records[0].code, 'MAILER_OTEL_FAILED');
  });

  it('should rethrow what the handler threw, not what an instrument threw', async () => {
    const thrown = new Error('the handler failed');
    const handler = instrumentHandler(
      async () => {
        throw thrown;
      },
      { ...breaking, logger: false },
    );
    await assert.rejects(handler(job, new AbortController().signal), (error) => error === thrown);
  });
});
