// Paths of the ported RetryTransport (src/retry/) that upstream's suites
// leave out: the default wait, the validation of the options, and receipts
// without a retryable flag.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createMessage } = require('../../index.js');
const { RetryTransport, createRetryTransport } = require('../../src/retry/index.js');

const message = () =>
  createMessage({
    from: 'alex@example.com',
    to: 'bob@example.com',
    subject: 'Hello',
    content: { text: 'Hi' },
  });
const sequence = (...results) => {
  let calls = 0;
  return {
    id: 'base',
    get calls() {
      return calls;
    },
    send: async () => results[Math.min(calls++, results.length - 1)],
    async *sendMany() {},
  };
};
const failure = (retryable) => ({
  successful: false,
  errorMessages: ['Busy'],
  errors: [{ message: 'Busy', category: 'server-error', code: 'busy', retryable }],
});
const success = { successful: true, messageId: 'ok' };

describe('Retry', () => {
  it('should validate the options', () => {
    const base = sequence(success);
    assert.throws(() => createRetryTransport(base, { maxAttempts: 0 }), {
      name: 'MailerRangeError',
      code: 'ALX_ERR_INVALID_CONFIG',
      message: 'maxAttempts must be an integer greater than or equal to 1.',
    });
    assert.throws(() => createRetryTransport(base, { backoff: { factor: 0.5 } }), {
      name: 'MailerRangeError',
      code: 'ALX_ERR_INVALID_CONFIG',
      message: 'backoff.factor must be greater than or equal to 1.',
    });
    assert.ok(new RetryTransport(base) instanceof RetryTransport);
  });

  it('should sleep between attempts in the default wait and stop on an abort', async () => {
    const base = sequence(failure(true), success);
    const options = { maxAttempts: 2, backoff: { baseDelayMilliseconds: 10 }, jitter: 'none' };
    const receipt = await createRetryTransport(base, options).send(message());
    assert.strictEqual(receipt.successful, true);
    assert.strictEqual(base.calls, 2);

    const controller = new AbortController();
    const slow = { ...options, backoff: { baseDelayMilliseconds: 5000 } };
    const sending = createRetryTransport(sequence(failure(true)), slow).send(message(), {
      signal: controller.signal,
    });
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(sending, { name: 'AbortError' });
  });

  it('should retry a receipt without a retryable flag by its errors', async () => {
    const unflagged = failure(true);
    const base = sequence(unflagged, success);
    const receipt = await createRetryTransport(base, {
      maxAttempts: 2,
      wait: async () => {},
    }).send(message());
    assert.strictEqual(receipt.successful, true);

    const custom = sequence(failure(false), success);
    const forced = await createRetryTransport(custom, {
      maxAttempts: 2,
      wait: async () => {},
      shouldRetry: ({ kind }) => kind === 'receipt',
    }).send(message());
    assert.strictEqual(forced.successful, true);
    assert.strictEqual(custom.calls, 2);

    const final = await createRetryTransport(sequence(failure(true)), {
      maxAttempts: 1,
    }).send(message());
    assert.strictEqual(final.retryable, true);
    assert.strictEqual(final.attempts, 1);
  });

  it('should reject the default wait with an AbortError for a signal without a reason', async () => {
    const { createRetryConfig } = require('../../src/retry/config.js');
    const { wait } = createRetryConfig();
    const signal = {
      aborted: true,
      reason: undefined,
      throwIfAborted() {},
      addEventListener() {},
      removeEventListener() {},
    };
    await assert.rejects(wait({ delayMilliseconds: 10 }, signal), { name: 'AbortError' });
  });

  const unknownDelivery = {
    successful: false,
    errorMessages: ['Timed out after the request was sent'],
    errors: [{ message: 'Timed out', category: 'timeout', code: 'timeout', retryable: true }],
    deliveryUnknown: true,
  };

  it('should not retry a receipt of unknown delivery, unless shouldRetry says so', async () => {
    const base = sequence(unknownDelivery, { successful: true, messageId: 'm1' });
    const receipt = await new RetryTransport(base, { maxAttempts: 3 }).send(message());
    assert.strictEqual(base.calls, 1);
    assert.strictEqual(receipt.retryable, false);
    assert.strictEqual(receipt.deliveryUnknown, true);

    const opted = sequence(unknownDelivery, { successful: true, messageId: 'm1' });
    const transport = new RetryTransport(opted, {
      maxAttempts: 3,
      shouldRetry: () => true,
      wait: async () => {},
    });
    assert.strictEqual((await transport.send(message())).successful, true);
    assert.strictEqual(opted.calls, 2);
  });

  it('should send the same Message-ID on every attempt, without changing the message', async () => {
    const ids = [];
    const base = {
      id: 'base',
      send: async (sent) => {
        ids.push(sent.messageId);
        return ids.length < 3 ? failure(true) : { successful: true, messageId: 'm1' };
      },
      async *sendMany() {},
    };
    const original = message();
    await new RetryTransport(base, { maxAttempts: 3, wait: async () => {} }).send(original);
    assert.strictEqual(ids.length, 3);
    assert.match(ids[0], /^[0-9a-f-]+@example\.com$/);
    assert.deepStrictEqual(new Set(ids).size, 1);
    assert.strictEqual(original.messageId, undefined);
    const own = createMessage({
      from: 'a@example.com',
      to: 'b@example.com',
      content: {},
      messageId: 'own@example.com',
    });
    ids.length = 2;
    await new RetryTransport(base, { maxAttempts: 1 }).send(own);
    assert.strictEqual(ids[2], 'own@example.com');
  });

  it('should let onRetry hear the retries of the decorator and reach the wrapped transport', async () => {
    const events = [];
    const seen = [];
    const base = sequence(failure(true), failure(true), success);
    const send = base.send;
    base.send = (sent, options) => {
      seen.push(options?.onRetry);
      return send(sent, options);
    };
    const onRetry = (event) => events.push(event);
    const transport = new RetryTransport(base, {
      maxAttempts: 3,
      jitter: 'none',
      backoff: { baseDelayMilliseconds: 10, factor: 2 },
      wait: async () => {},
    });
    assert.strictEqual((await transport.send(message(), { onRetry })).successful, true);
    assert.deepStrictEqual(events, [
      { attempt: 1, delayMilliseconds: 10, error: failure(true).errors[0] },
      { attempt: 2, delayMilliseconds: 20, error: failure(true).errors[0] },
    ]);
    assert.deepStrictEqual(seen, [onRetry, onRetry, onRetry]);
  });

  it('should reject on a bug of the wrapped transport, and retry a network TypeError', async () => {
    let calls = 0;
    const bug = new TypeError("Cannot read properties of undefined (reading 'address')");
    const buggy = {
      id: 'base',
      send: async () => {
        calls++;
        throw bug;
      },
      async *sendMany() {},
    };
    const options = { maxAttempts: 3, wait: async () => {} };
    await assert.rejects(
      new RetryTransport(buggy, options).send(message()),
      (error) => error === bug,
    );
    assert.strictEqual(calls, 1);

    calls = 0;
    const network = new TypeError('fetch failed', {
      cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
    });
    const flaky = {
      ...buggy,
      send: async () => {
        calls++;
        throw network;
      },
    };
    const receipt = await new RetryTransport(flaky, options).send(message());
    assert.strictEqual(receipt.successful, false);
    assert.strictEqual(calls, 3);
  });

  it('should retry on when onRetry throws or rejects, and tell it', async (t) => {
    const warnings = [];
    t.mock.method(process, 'emitWarning', (_text, options) => warnings.push(options.code));
    for (const onRetry of [
      () => {
        throw new Error('metrics down');
      },
      async () => {
        throw new Error('metrics down');
      },
    ]) {
      const base = sequence(failure(true), success);
      const transport = new RetryTransport(base, { maxAttempts: 2, wait: async () => {} });
      assert.strictEqual((await transport.send(message(), { onRetry })).successful, true);
      assert.strictEqual(base.calls, 2);
    }
    await new Promise(setImmediate);
    assert.deepStrictEqual(warnings, [
      'MAILER_RETRY_LISTENER_FAILED',
      'MAILER_RETRY_LISTENER_FAILED',
    ]);
  });

  it('should reject on a bug whose message holds a word of a category, never retry it', async () => {
    // A bug is told by its type, its code and its cause, not by its words: "connect" is a word
    // of the network, "config" of the configuration.
    for (const bug of [
      new TypeError('this.config.connect is not a function'),
      new TypeError("Cannot read properties of undefined (reading 'config')"),
      new RangeError('Invalid time value'),
    ]) {
      let calls = 0;
      const buggy = {
        id: 'base',
        send: async () => {
          calls++;
          throw bug;
        },
        async *sendMany() {},
      };
      const transport = new RetryTransport(buggy, { maxAttempts: 3, wait: async () => {} });
      await assert.rejects(transport.send(message()), (error) => error === bug);
      assert.strictEqual(calls, 1, bug.message);
    }
  });

  it('should make the Message-ID pinned for every attempt with generateId', async () => {
    const ids = [];
    const base = sequence(failure(true), success);
    const send = base.send;
    base.send = (sent, options) => {
      ids.push(sent.messageId);
      return send(sent, options);
    };
    const transport = new RetryTransport(base, {
      maxAttempts: 2,
      wait: async () => {},
      generateId: () => '01JRETRY',
    });
    await transport.send(message());
    assert.deepStrictEqual(ids, ['01JRETRY@example.com', '01JRETRY@example.com']);
  });

  it('should let the logger hear each retry it schedules', async () => {
    const records = [];
    const transport = new RetryTransport(sequence(failure(true), success), {
      maxAttempts: 2,
      jitter: 'none',
      backoff: { baseDelayMilliseconds: 5 },
      wait: async () => {},
      logger: { debug: (properties, text) => records.push([properties, text]) },
    });
    await transport.send(message());
    assert.deepStrictEqual(records, [
      [{ transport: 'retry', attempt: 1, delayMilliseconds: 5 }, 'Retrying send'],
    ]);
  });

  it('should hold at most maxConcurrent receipts back behind a slow first message', async () => {
    let started = 0;
    let releaseFirst;
    const first = new Promise((resolve) => (releaseFirst = resolve));
    const base = {
      id: 'base',
      send: async () => {
        const index = started++;
        if (index === 0) await first;
        return { successful: true, messageId: `m${index}`, provider: 'base' };
      },
      async *sendMany() {},
    };
    const transport = createRetryTransport(base, {
      maxAttempts: 1,
      sendMany: { maxConcurrent: 2 },
    });
    const messages = (function* () {
      for (let index = 0; index < 100; index++) yield message();
    })();
    const receipts = transport.sendMany(messages)[Symbol.asyncIterator]();
    const pending = receipts.next();
    for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
    // The first, the one that took its freed slot, and one more: the two
    // finished ones wait for the first, and nothing else starts.
    assert.strictEqual(started, 3);
    releaseFirst();
    assert.strictEqual((await pending).value.messageId, 'm0');
    await receipts.return();
  });
});
