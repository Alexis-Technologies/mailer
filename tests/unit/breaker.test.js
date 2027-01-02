// Not ported: tests of ./breaker, ported from unemail's circuit breaker,
// against a fake transport.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createMessage } = require('../../index.js');
const { CircuitBreakerTransport } = require('../../src/breaker/index.js');
const { collect, failed, fakeTransport, sent } = require('../helpers/decorators/fake.js');

const message = (subject = 'Hello') =>
  createMessage({ from: 'a@example.com', to: 'b@example.com', subject, content: { text: 'x' } });

const clock = () => {
  let time = 0;
  return { now: () => time, advance: (ms) => (time += ms) };
};

const deferred = () => {
  let resolve;
  const promise = new Promise((_resolve) => {
    resolve = _resolve;
  });
  return { promise, resolve };
};

describe('Breaker', () => {
  it('should open the circuit on failures of the provider in a row, and not count others', async () => {
    const answers = ['network', 'timeout', 'validation', 'server-error', 'rate-limit', 'network'];
    const inner = fakeTransport((_m, index) =>
      index < answers.length ? failed(answers[index]) : sent('ok'),
    );
    const time = clock();
    const states = [];
    const breaker = new CircuitBreakerTransport(inner, {
      failureThreshold: 3,
      now: time.now,
      onStateChange: (state, previous) => states.push(`${previous}->${state}`),
    });
    // network, timeout: 2; validation answers, so the count starts again;
    // server-error: 1; rate-limit is no failure of health: 0; network: 1.
    for (let i = 0; i < answers.length; i++) await breaker.send(message());
    assert.strictEqual(breaker.state, 'closed');
    inner.calls.length = 0;
    const failing = fakeTransport(() => failed('service-unavailable'));
    const tripped = new CircuitBreakerTransport(failing, { failureThreshold: 2, now: time.now });
    await tripped.send(message());
    await tripped.send(message());
    assert.strictEqual(tripped.state, 'open');
    assert.deepStrictEqual(states, []);
  });

  it('should answer at once while the circuit is open, with the time left', async () => {
    const time = clock();
    const inner = fakeTransport(() => failed('network'));
    const breaker = new CircuitBreakerTransport(inner, {
      failureThreshold: 1,
      resetTimeoutMs: 10_000,
      now: time.now,
    });
    await breaker.send(message());
    time.advance(2_500);
    const refused = await breaker.send(message());
    assert.strictEqual(inner.calls.length, 1);
    assert.strictEqual(refused.successful, false);
    assert.strictEqual(refused.retryable, true);
    assert.strictEqual(refused.provider, 'fake');
    assert.strictEqual(refused.errors[0].category, 'service-unavailable');
    assert.strictEqual(refused.errors[0].code, 'breaker.open');
    assert.strictEqual(refused.errors[0].retryAfterMilliseconds, 7_500);
    assert.match(refused.errorMessages[0], /circuit of fake is open after 1 failures/);
  });

  it('should let one probe through when half-open, and close the circuit on its success', async () => {
    const time = clock();
    const probe = deferred();
    let failing = true;
    const inner = fakeTransport(() => (failing ? failed('network') : probe.promise));
    const states = [];
    const breaker = new CircuitBreakerTransport(inner, {
      failureThreshold: 1,
      resetTimeoutMs: 1_000,
      now: time.now,
      onStateChange: (state, previous) => states.push(`${previous}->${state}`),
    });
    await breaker.send(message());
    time.advance(1_000);
    assert.strictEqual(breaker.state, 'half-open');
    failing = false;
    const first = breaker.send(message('probe'));
    // Changed in the port: unemail let every send through while half-open.
    const second = await breaker.send(message('during the probe'));
    assert.strictEqual(second.errors[0].code, 'breaker.open');
    assert.strictEqual(second.errors[0].retryAfterMilliseconds, undefined);
    assert.strictEqual(inner.calls.length, 2);
    probe.resolve(sent('probe-ok'));
    assert.strictEqual((await first).messageId, 'probe-ok');
    assert.strictEqual(breaker.state, 'closed');
    assert.deepStrictEqual(states, ['closed->open', 'open->half-open', 'half-open->closed']);
  });

  it('should open it again on a failed or thrown probe, and free the probe on an abort', async () => {
    const time = clock();
    const outcomes = [failed('network'), failed('timeout'), { throw: new Error('socket hang up') }];
    const inner = fakeTransport((_m, index, options) => {
      if (index < outcomes.length) return outcomes[index];
      return new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(options.signal.reason));
      });
    });
    const breaker = new CircuitBreakerTransport(inner, {
      failureThreshold: 1,
      resetTimeoutMs: 1_000,
      now: time.now,
    });
    await breaker.send(message());
    time.advance(1_000);
    await breaker.send(message());
    assert.strictEqual(breaker.state, 'open');
    time.advance(1_000);
    await assert.rejects(breaker.send(message()), /socket hang up/);
    assert.strictEqual(breaker.state, 'open');
    time.advance(1_000);
    const controller = new AbortController();
    const aborted = breaker.send(message(), { signal: controller.signal });
    controller.abort(new Error('caller gave up'));
    await assert.rejects(aborted, /caller gave up/);
    // The abort learned nothing: the next send is a probe again.
    assert.strictEqual(breaker.state, 'half-open');
    await assert.rejects(
      breaker.send(message(), { signal: AbortSignal.abort(new Error('already')) }),
      /already/,
    );
  });

  it('should keep the batching of the wrapped transport in sendMany and stop when it opens', async () => {
    const time = clock();
    const inner = fakeTransport(
      (_m, index) => (index < 2 ? sent(`m${index}`) : failed('network')),
      {
        readAhead: 1,
      },
    );
    const breaker = new CircuitBreakerTransport(inner, {
      failureThreshold: 2,
      resetTimeoutMs: 1_000,
      now: time.now,
    });
    const messages = [];
    for (let i = 0; i < 7; i++) messages.push(message(`m${i}`));
    const receipts = await collect(breaker.sendMany(messages));
    assert.strictEqual(receipts.length, 7);
    // Two go, two fail and open the circuit; the one read ahead goes too.
    assert.deepStrictEqual(
      receipts.map((receipt) => receipt.successful || receipt.errors[0].category),
      [true, true, 'network', 'network', 'network', 'service-unavailable', 'service-unavailable'],
    );
    assert.ok(inner.calls.every((call) => call.operation === 'sendMany'));
    assert.strictEqual(inner.calls.length, 5);
    // Half-open: the first message is the probe, the others wait for it.
    time.advance(1_000);
    const answer = await collect(breaker.sendMany([message('p'), message('q')]));
    assert.deepStrictEqual(
      answer.map((receipt) => receipt.successful || receipt.errors[0].code || 'network'),
      ['network', 'breaker.open'],
    );
    assert.strictEqual(breaker.state, 'open');
  });

  it('should count a sendMany that throws, and fail the messages still out', async () => {
    const time = clock();
    const inner = fakeTransport(() => sent('x'), {
      overrides: {
        // oxlint-disable-next-line require-yield
        async *sendMany(messages) {
          await messages[Symbol.asyncIterator]().next();
          throw new Error('batch exploded');
        },
      },
    });
    const breaker = new CircuitBreakerTransport(inner, { failureThreshold: 1, now: time.now });
    await assert.rejects(collect(breaker.sendMany([message()])), /batch exploded/);
    assert.strictEqual(breaker.state, 'open');
    const empty = await collect(breaker.sendMany([]));
    assert.deepStrictEqual(empty, []);
  });

  it('should take a custom isFailure, and pass on sendRaw, verify and dispose', async () => {
    const time = clock();
    const inner = fakeTransport(() => failed('rejected'));
    const breaker = new CircuitBreakerTransport(inner, {
      failureThreshold: 1,
      isFailure: (receipt) => !receipt.successful,
      now: time.now,
    });
    const raw = { envelope: { from: 'a@example.com', to: ['b@example.com'] }, content: 'x' };
    await breaker.sendRaw(raw);
    assert.strictEqual(inner.calls[0].operation, 'sendRaw');
    assert.strictEqual(breaker.state, 'open');
    assert.strictEqual((await breaker.sendRaw(raw)).errors[0].code, 'breaker.open');
    await breaker.verify();
    assert.strictEqual(inner.verified, 1);
    await breaker[Symbol.asyncDispose]();
    assert.strictEqual(inner.disposed, 1);
    const plain = { id: 'plain', send: async () => sent('p'), async *sendMany() {} };
    const wrapped = new CircuitBreakerTransport(plain);
    assert.strictEqual((await wrapped.sendRaw(raw)).errors[0].category, 'configuration');
    await wrapped.verify();
    await wrapped[Symbol.asyncDispose]();
    let disposedSync = 0;
    await new CircuitBreakerTransport({ ...plain, [Symbol.dispose]: () => disposedSync++ })[
      Symbol.asyncDispose
    ]();
    assert.strictEqual(disposedSync, 1);
    await assert.rejects(
      wrapped.sendRaw(raw, { signal: AbortSignal.abort(new Error('no')) }),
      /no/,
    );
  });

  it('should make a listener that throws a warning, and check the options', async (t) => {
    const warnings = [];
    t.mock.method(process, 'emitWarning', (text, options) => warnings.push([text, options.code]));
    const breaker = new CircuitBreakerTransport(
      fakeTransport(() => failed('network')),
      {
        failureThreshold: 1,
        onStateChange: () => {
          throw new Error('listener broke');
        },
      },
    );
    const receipt = await breaker.send(message());
    assert.strictEqual(receipt.errors[0].category, 'network');
    assert.deepStrictEqual(warnings, [
      [
        'The onStateChange of CircuitBreakerTransport threw: listener broke',
        'MAILER_BREAKER_LISTENER_FAILED',
      ],
    ]);
    // An async listener that rejects is told too, rather than left unhandled.
    const rejecting = new CircuitBreakerTransport(
      fakeTransport(() => failed('network')),
      {
        failureThreshold: 1,
        onStateChange: async () => {
          throw new Error('async listener broke');
        },
      },
    );
    await rejecting.send(message());
    await new Promise(setImmediate);
    assert.deepStrictEqual(warnings.at(-1), [
      'The onStateChange of CircuitBreakerTransport threw: async listener broke',
      'MAILER_BREAKER_LISTENER_FAILED',
    ]);
    const inner = fakeTransport();
    assert.throws(
      () => new CircuitBreakerTransport(inner, { failureThreshold: 0 }),
      /failureThreshold/,
    );
    assert.throws(
      () => new CircuitBreakerTransport(inner, { failureThreshold: 1.5 }),
      /failureThreshold/,
    );
    assert.throws(
      () => new CircuitBreakerTransport(inner, { resetTimeoutMs: 0 }),
      /resetTimeoutMs/,
    );
    assert.throws(
      () => new CircuitBreakerTransport(inner, { resetTimeoutMs: Infinity }),
      /resetTimeoutMs/,
    );
    assert.throws(
      () => new CircuitBreakerTransport(inner, { resetTimeoutMs: '1' }),
      /resetTimeoutMs/,
    );
    assert.throws(
      () => new CircuitBreakerTransport(inner, { isFailure: true }),
      /isFailure must be a function/,
    );
    const defaults = new CircuitBreakerTransport(inner);
    assert.strictEqual(defaults.config.failureThreshold, 5);
    assert.strictEqual(defaults.config.resetTimeoutMs, 30_000);
    assert.strictEqual(defaults.id, 'fake');
  });

  it('should tell a listener that throws to its logger, and nothing with logger: false', async (t) => {
    // Before: a process warning, with a logger or with `false`.
    const warnings = [];
    t.mock.method(process, 'emitWarning', (_text, options) => warnings.push(options?.code));
    const printed = [];
    t.mock.method(console, 'warn', (text) => printed.push(text));
    const broken = () => {
      throw new Error('listener broke');
    };
    const breakerOf = (logger) =>
      new CircuitBreakerTransport(
        fakeTransport(() => failed('network')),
        { failureThreshold: 1, now: broken, isFailure: broken, onStateChange: broken, logger },
      );
    const quiet = breakerOf(false);
    const receipt = await quiet.send(message());
    assert.strictEqual(receipt.errors[0].category, 'network');
    assert.strictEqual(quiet.state, 'open');
    assert.deepStrictEqual(warnings, []);
    assert.deepStrictEqual(printed, []);
    const records = [];
    const logged = breakerOf({ warn: (record, text) => records.push([record.code, text]) });
    assert.strictEqual((await logged.send(message())).errors[0].category, 'network');
    assert.deepStrictEqual(
      records.filter((record) => record[0] === 'MAILER_BREAKER_LISTENER_FAILED'),
      [
        [
          'MAILER_BREAKER_LISTENER_FAILED',
          'The isFailure of CircuitBreakerTransport threw: listener broke',
        ],
        [
          'MAILER_BREAKER_LISTENER_FAILED',
          'The now of CircuitBreakerTransport threw: listener broke',
        ],
        [
          'MAILER_BREAKER_LISTENER_FAILED',
          'The onStateChange of CircuitBreakerTransport threw: listener broke',
        ],
      ],
    );
    assert.deepStrictEqual(warnings, []);
  });

  it('should free the place of a probe a batch left before its answer', async () => {
    // Before: a probe admitted while the wrapped transport read ahead, and left
    // unanswered when the caller stopped reading, kept the circuit probing: it
    // refused every send for good.
    const time = clock();
    const inner = fakeTransport(
      (_message, index) => (index === 0 ? failed('network') : sent(`m${index}`)),
      { readAhead: 1 },
    );
    const breaker = new CircuitBreakerTransport(inner, {
      failureThreshold: 1,
      resetTimeoutMs: 1,
      now: time.now,
    });
    const receipts = breaker.sendMany([message('a'), message('b'), message('c')]);
    const iterator = receipts[Symbol.asyncIterator]();
    assert.strictEqual((await iterator.next()).value.successful, false);
    // The circuit is open; once its timeout passes, the next message read is the probe.
    time.advance(1);
    assert.strictEqual((await iterator.next()).value.successful, true);
    await iterator.return();
    assert.strictEqual(breaker.state, 'half-open');
    const receipt = await breaker.send(message('d'));
    assert.strictEqual(receipt.successful, true);
    assert.strictEqual(breaker.state, 'closed');
  });

  it('should fail a probe that does not answer in time, and send a new one later', async () => {
    // Before: a probe that hung held the circuit half-open, refusing every send.
    const time = clock();
    let hang = true;
    const inner = fakeTransport((_message, index) => {
      if (index === 0) return failed('network');
      return hang ? new Promise(() => {}) : sent(`m${index}`);
    });
    const breaker = new CircuitBreakerTransport(inner, {
      failureThreshold: 1,
      resetTimeoutMs: 100,
      probeTimeoutMs: 50,
      now: time.now,
    });
    await breaker.send(message());
    time.advance(100);
    breaker.send(message()); // the probe, which hangs
    time.advance(49);
    assert.strictEqual((await breaker.send(message())).errors[0].code, 'breaker.open');
    time.advance(1);
    const reopened = await breaker.send(message());
    assert.strictEqual(reopened.errors[0].code, 'breaker.open');
    assert.strictEqual(reopened.errors[0].retryAfterMilliseconds, 100);
    hang = false;
    time.advance(100);
    assert.strictEqual((await breaker.send(message())).successful, true);
    assert.strictEqual(breaker.state, 'closed');
  });

  it('should count a late result only in the period of the circuit it was sent in', async () => {
    // Before: a failure of a send made before the circuit opened and closed
    // again counted in the new closed period.
    const time = clock();
    let failLate;
    const inner = fakeTransport((_message, index) => {
      if (index === 0) {
        return new Promise((resolve) => (failLate = () => resolve(failed('network'))));
      }
      return index === 1 ? failed('network') : sent(`m${index}`);
    });
    const breaker = new CircuitBreakerTransport(inner, {
      failureThreshold: 1,
      resetTimeoutMs: 10,
      now: time.now,
    });
    const late = breaker.send(message('slow'));
    await breaker.send(message('fails'));
    assert.strictEqual(breaker.state, 'open');
    time.advance(10);
    await breaker.send(message('probe'));
    assert.strictEqual(breaker.state, 'closed');
    failLate();
    await late;
    assert.strictEqual(breaker.state, 'closed');
  });

  it('should count a batch that throws as one failure, and an isFailure that throws as a warning', async (t) => {
    // Before: each message the batch held counted, and a throwing isFailure
    // turned the send into a rejection.
    const boom = new Error('connection lost');
    const inner = fakeTransport(() => ({ throw: boom }), { readAhead: 3 });
    const breaker = new CircuitBreakerTransport(inner, { failureThreshold: 2 });
    await assert.rejects(
      collect(breaker.sendMany([message(), message(), message(), message()])),
      /connection lost/,
    );
    assert.strictEqual(breaker.state, 'closed');
    const warnings = [];
    t.mock.method(process, 'emitWarning', (text, options) => warnings.push(options.code));
    const judged = new CircuitBreakerTransport(
      fakeTransport(() => failed('network')),
      {
        failureThreshold: 1,
        isFailure: () => {
          throw new Error('cannot judge');
        },
      },
    );
    const receipt = await judged.send(message());
    assert.strictEqual(receipt.successful, false);
    assert.strictEqual(judged.state, 'open');
    assert.deepStrictEqual(warnings, ['MAILER_BREAKER_LISTENER_FAILED']);
  });

  it('should not move the circuit on a jump of the time of day', async (t) => {
    // Before: the default clock was Date.now, so a correction of the system
    // time half-opened a circuit early, or held it open long.
    let shift = 0;
    const realNow = Date.now.bind(Date);
    t.mock.method(Date, 'now', () => realNow() + shift);
    const breaker = new CircuitBreakerTransport(
      fakeTransport(() => failed('network')),
      {
        failureThreshold: 1,
        resetTimeoutMs: 60_000,
      },
    );
    await breaker.send(message());
    assert.strictEqual(breaker.state, 'open');
    shift = 60 * 60 * 1000;
    assert.strictEqual(breaker.state, 'open');
  });

  it('should give the last time a clock gave when it throws', async (t) => {
    // Before: a now() that threw fell back to Date.now, another clock, so a
    // circuit opened on a monotonic clock waited about fifty years to retry.
    const warned = [];
    t.mock.method(process, 'emitWarning', (_text, options) => warned.push(options?.code));
    let time = 1000;
    let throws = false;
    const breaker = new CircuitBreakerTransport(
      fakeTransport(() => failed('network')),
      {
        failureThreshold: 1,
        resetTimeoutMs: 60_000,
        now: () => {
          if (throws) throw new Error('clock gone');
          return time;
        },
      },
    );
    await breaker.send(message());
    throws = true;
    const refused = await breaker.send(message());
    assert.strictEqual(refused.successful, false);
    assert.ok(refused.errors[0].retryAfterMilliseconds <= 60_000);
    assert.ok(warned.includes('MAILER_BREAKER_LISTENER_FAILED'));
    throws = false;
    time += 60_000;
    assert.strictEqual(breaker.state, 'half-open');
  });

  it('should judge a failed receipt without errors by the classification of its text', async () => {
    // A transport of the application need not give the structured errors.
    const texts = ['Connection refused by api.example.com', 'Invalid recipient address'];
    const inner = fakeTransport((_m, index) => ({
      successful: false,
      errorMessages: [texts[index % 2 === 0 ? 0 : 1]],
    }));
    const breaker = new CircuitBreakerTransport(inner, { failureThreshold: 2 });
    // A network failure counts; a refused address answers that the provider is up.
    assert.strictEqual((await breaker.send(message())).successful, false);
    assert.strictEqual((await breaker.send(message())).successful, false);
    assert.strictEqual(breaker.state, 'closed');
    const down = fakeTransport(() => ({ successful: false, errorMessages: [texts[0]] }));
    const tripped = new CircuitBreakerTransport(down, { failureThreshold: 2 });
    await tripped.send(message());
    await tripped.send(message());
    assert.strictEqual(tripped.state, 'open');
  });
});
