// Paths of the ported PoolTransport (src/pool/) that upstream's suites leave
// out: weights that leave nothing to pick, aborts before a send, a timeout
// without a caller signal, and a transport whose dispose throws.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createMessage } = require('../../index.js');
const { MockTransport } = require('../../src/mock/index.js');
const { PoolTransport } = require('../../src/pool/index.js');

const message = () =>
  createMessage({
    from: 'alex@example.com',
    to: 'bob@example.com',
    subject: 'Hello',
    content: { text: 'Hi' },
  });

describe('Pool', () => {
  it('should need an enabled transport with a positive weight for a weighted pool', () => {
    assert.throws(
      () =>
        new PoolTransport({
          strategy: 'weighted',
          transports: [{ transport: new MockTransport(), weight: 0 }],
        }),
      { message: 'Weighted strategy requires at least one enabled transport with positive weight' },
    );
  });

  it('should reject a send and a batch on an aborted signal before any transport', async () => {
    const mock = new MockTransport();
    const pool = new PoolTransport({ strategy: 'round-robin', transports: [{ transport: mock }] });
    const signal = AbortSignal.abort();
    await assert.rejects(pool.send(message(), { signal }), { name: 'AbortError' });
    await assert.rejects(pool.sendMany([message()], { signal })[Symbol.asyncIterator]().next(), {
      name: 'AbortError',
    });
    assert.strictEqual(mock.getSentMessagesCount(), 0);
  });

  it('should apply a timeout without a caller signal, and stop retries at the last transport', async () => {
    const failing = new MockTransport({
      defaultResponse: { successful: false, errorMessages: ['Down'] },
    });
    const pool = new PoolTransport({
      strategy: 'priority',
      transports: [{ transport: failing }],
      timeout: 1000,
      maxRetries: 3,
    });
    const receipt = await pool.send(message());
    assert.strictEqual(receipt.successful, false);
    assert.strictEqual(failing.getSentMessagesCount(), 1);
  });

  it('should dispose of every transport once, and bring the failures together', async () => {
    const disposed = [];
    const transport = (id, dispose) => ({
      id,
      send: async () => ({ successful: true, messageId: 'x' }),
      async *sendMany() {},
      ...dispose,
    });
    const syncError = new Error('sync dispose failed');
    const asyncError = new Error('async dispose failed');
    const shared = transport('shared', {
      async [Symbol.asyncDispose]() {
        disposed.push('shared');
      },
    });
    const pool = new PoolTransport({
      strategy: 'round-robin',
      transports: [
        {
          transport: transport('sync', {
            [Symbol.dispose]() {
              disposed.push('sync');
              throw syncError;
            },
          }),
        },
        // Throws before it returns a promise.
        {
          transport: transport('eager', {
            [Symbol.asyncDispose]() {
              disposed.push('eager');
              throw asyncError;
            },
          }),
        },
        { transport: shared },
        { transport: shared },
        {
          transport: transport('last', {
            [Symbol.dispose]() {
              disposed.push('last');
            },
          }),
        },
      ],
    });
    await assert.rejects(pool[Symbol.asyncDispose](), (error) => {
      assert.ok(error instanceof AggregateError);
      assert.deepStrictEqual(error.errors, [syncError, asyncError]);
      return true;
    });
    assert.deepStrictEqual(disposed, ['sync', 'eager', 'shared', 'last']);
  });

  const failing = (receipt, sent = []) => ({
    id: 'failing',
    send: async (sentMessage) => {
      sent.push(sentMessage);
      return receipt;
    },
    async *sendMany() {},
  });
  const rejected = (category, extra = {}) => ({
    successful: false,
    errorMessages: [category],
    errors: [{ message: category, category, code: category, retryable: category !== 'rejected' }],
    ...extra,
  });

  it('should stop failover at a rejected message or an unknown delivery, not at an auth failure', async () => {
    for (const [first, isFailedOver] of [
      [rejected('rejected'), false],
      [rejected('validation'), false],
      [rejected('timeout', { deliveryUnknown: true }), false],
      [rejected('auth'), true],
      [rejected('service-unavailable'), true],
    ]) {
      const second = [];
      const pool = new PoolTransport({
        strategy: 'priority',
        transports: [
          { transport: failing(first), priority: 2 },
          { transport: failing({ successful: true, messageId: 'm2' }, second), priority: 1 },
        ],
      });
      const receipt = await pool.send(message());
      assert.strictEqual(second.length === 1, isFailedOver, first.errors[0].category);
      assert.strictEqual(receipt.successful, isFailedOver);
      if (!isFailedOver) {
        assert.strictEqual(receipt.retryable, false);
        assert.strictEqual(receipt.deliveryUnknown, first.deliveryUnknown);
      }
    }
  });

  it('should send the same Message-ID through every transport of a failover', async () => {
    const sent = [];
    const pool = new PoolTransport({
      strategy: 'priority',
      transports: [
        { transport: failing(rejected('auth'), sent), priority: 2 },
        { transport: failing({ successful: true, messageId: 'm2' }, sent), priority: 1 },
      ],
    });
    await pool.send(message());
    assert.strictEqual(sent.length, 2);
    assert.ok(sent[0].messageId);
    assert.strictEqual(sent[0].messageId, sent[1].messageId);
  });

  it('should reject with the reason of the signal on an abort', async () => {
    const controller = new AbortController();
    const reason = new Error('Stop.');
    controller.abort(reason);
    const pool = new PoolTransport({
      strategy: 'round-robin',
      transports: [{ transport: failing({ successful: true, messageId: 'x' }) }],
    });
    await assert.rejects(pool.send(message(), { signal: controller.signal }), (e) => e === reason);
    const batch = pool.sendMany([message()], { signal: controller.signal });
    await assert.rejects(batch[Symbol.asyncIterator]().next(), (e) => e === reason);
  });

  it('should let random make the choices, and generateId the pinned Message-ID', async () => {
    const received = [];
    const recording = (id) => ({
      id,
      send: async (sent) => {
        received.push([id, sent.messageId]);
        return { successful: true, messageId: id };
      },
      async *sendMany() {},
    });
    const values = [0.9, 0.1];
    const pool = new PoolTransport({
      strategy: 'weighted',
      transports: [
        { transport: recording('a'), weight: 1 },
        { transport: recording('b'), weight: 1 },
      ],
      random: () => values.shift(),
      generateId: (kind) => `01JPOOL.${kind}`,
    });
    await pool.send(message());
    await pool.send(message());
    assert.deepStrictEqual(received, [
      ['b', '01JPOOL.message-id@example.com'],
      ['a', '01JPOOL.message-id@example.com'],
    ]);
  });

  it('should let the logger hear a selector that throws and a failover', async () => {
    const records = [];
    const logger = {
      debug: (properties, text) => records.push(['debug', properties, text]),
      warn: (properties, text) => records.push(['warn', properties, text]),
    };
    const refused = { successful: false, errorMessages: ['Busy'], errors: [], retryable: true };
    const pool = new PoolTransport({
      strategy: 'selector-based',
      logger,
      // The first candidate first, so that the busy one fails over.
      random: () => 0,
      transports: [
        {
          transport: failing(refused),
          // A selector by recipient whose error names the address.
          selector: () => {
            throw new Error('No route for ann@example.com');
          },
        },
        { transport: failing(refused) },
        { transport: failing({ successful: true, messageId: 'x' }) },
      ],
    });
    assert.strictEqual((await pool.send(message())).successful, true);
    const warns = records.filter(([level]) => level === 'warn');
    assert.ok(warns.length >= 1);
    assert.deepStrictEqual(warns[0][1], {
      transport: 'pool',
      index: 0,
      error: 'No route for [REDACTED]',
    });
    assert.ok(records.some(([level, , text]) => level === 'debug' && text === 'Pool failing over'));
  });

  it('should go on with round-robin across sends and batches', async () => {
    const first = new MockTransport();
    const second = new MockTransport();
    const pool = new PoolTransport({
      strategy: 'round-robin',
      transports: [{ transport: first }, { transport: second }],
    });
    await pool.send(message());
    for (let batch = 0; batch < 3; batch++) {
      for await (const receipt of pool.sendMany([message()])) assert.ok(receipt.successful);
    }
    // Upstream reset the rotation for each batch, so a batch of one message
    // always went through the first transport.
    assert.strictEqual(first.getSentMessagesCount(), 2);
    assert.strictEqual(second.getSentMessagesCount(), 2);
  });

  it('should refuse continueOnSuccess, which would deliver a message twice', () => {
    const transports = [{ transport: new MockTransport() }];
    assert.throws(
      () => new PoolTransport({ strategy: 'priority', transports, continueOnSuccess: true }),
      {
        name: 'MailerTypeError',
        code: 'ALX_ERR_INVALID_CONFIG',
        message: /deliver a sent message again/,
      },
    );
    assert.ok(new PoolTransport({ strategy: 'priority', transports, continueOnSuccess: false }));
  });

  it('should tell in verifyAll how each transport did, a revoked key among them', async () => {
    // Before: verify() passed when any transport verified, so a key a provider
    // had revoked did not show while another still sent.
    const ok = {
      id: 'ok',
      send: async () => ({ successful: true, messageId: 'm' }),
      verify: async () => {},
    };
    const revoked = {
      id: 'revoked',
      send: async () => ({ successful: true, messageId: 'm' }),
      verify: async () => {
        throw new Error('401 Unauthorized');
      },
    };
    const plain = { id: 'plain', send: async () => ({ successful: true, messageId: 'm' }) };
    const off = {
      id: 'off',
      send: async () => ({ successful: true, messageId: 'm' }),
      verify: async () => {},
    };
    const pool = new PoolTransport({
      strategy: 'priority',
      transports: [
        { transport: ok },
        { transport: revoked },
        { transport: plain },
        { transport: off, enabled: false },
      ],
    });
    await pool.verify();
    const results = await pool.verifyAll();
    assert.deepStrictEqual(
      results.map((result) => [result.id, result.index, result.status]),
      [
        ['ok', 0, 'verified'],
        ['revoked', 1, 'failed'],
        ['plain', 2, 'unverifiable'],
      ],
    );
    assert.match(results[1].error.message, /401/);
    const controller = new AbortController();
    controller.abort(new Error('stop'));
    await assert.rejects(pool.verifyAll({ signal: controller.signal }), /stop/);
  });

  it('should reject the send on a bug of a transport rather than fail over', async () => {
    const later = [];
    const buggy = {
      id: 'buggy',
      // Reads a property of undefined.
      send: async (sentMessage) => sentMessage.envelope.from,
      async *sendMany() {},
    };
    const pool = new PoolTransport({
      strategy: 'priority',
      transports: [
        { transport: buggy, priority: 2 },
        { transport: failing({ successful: true, messageId: 'x' }, later), priority: 1 },
      ],
    });
    // The bug may have struck after the message went out: sending it through
    // another transport could deliver it twice, and would hide the bug.
    await assert.rejects(pool.send(message()), TypeError);
    assert.deepStrictEqual(later, []);
    // A network failure that fetch reports as a TypeError still fails over.
    const offline = {
      id: 'offline',
      send: async () => {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
        });
      },
      async *sendMany() {},
    };
    const failover = new PoolTransport({
      strategy: 'priority',
      transports: [
        { transport: offline, priority: 2 },
        { transport: failing({ successful: true, messageId: 'x' }, later), priority: 1 },
      ],
    });
    assert.strictEqual((await failover.send(message())).successful, true);
    assert.strictEqual(later.length, 1);
  });

  it('should stop failover at a recipient of a channel no route would reach, not at an unreachable handset', async () => {
    const { createChannelMessage } = require('../../src/channels/index.js');
    const sms = createChannelMessage({ channel: 'sms', to: '+380671234567', text: 'Code 1234' });
    // Before: only validation and rejected stopped it, so an opted-out number
    // was sent through every provider of the pool.
    for (const [category, isFailedOver] of [
      ['invalid-recipient', false],
      ['opted-out', false],
      ['outside-window', false],
      ['blocked', false],
      ['unregistered', false],
      ['not-on-channel', false],
      ['unreachable', true],
      ['unsupported', true],
    ]) {
      const second = [];
      const pool = new PoolTransport({
        strategy: 'priority',
        transports: [
          { transport: failing(rejected(category)), priority: 2 },
          { transport: failing({ successful: true, messageId: 'SM2' }, second), priority: 1 },
        ],
      });
      const receipt = await pool.send(sms);
      assert.strictEqual(second.length === 1, isFailedOver, category);
      assert.strictEqual(receipt.successful, isFailedOver, category);
      if (!isFailedOver) {
        assert.strictEqual(receipt.retryable, false);
        assert.strictEqual(receipt.errors[0].category, category);
      }
    }
  });
});
