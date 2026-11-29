// Not ported: tests of ./audit, the states of a message and its sinks.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  auditEventOfDeliveryEvent,
  combineAuditSinks,
  createLoggerAuditSink,
  createMemoryAuditSink,
  isFinalState,
  stateOf,
  stateOfDeliveryEvent,
} = require('../../src/audit/index.js');

const eventOf = (state, extra = {}) => ({
  id: `${state}-${extra.attempt ?? 1}`,
  state,
  at: '2026-10-18T00:00:00.000Z',
  source: 'worker',
  correlationId: 'c1',
  attempt: 1,
  ...extra,
});

describe('Audit', () => {
  it('should make the state of a message its furthest event, whatever their order', () => {
    assert.strictEqual(stateOf([]), undefined);
    assert.strictEqual(
      stateOf([eventOf('queued'), eventOf('rendered'), eventOf('submitted'), eventOf('accepted')]),
      'accepted',
    );
    // A retry queues it again, and its accept still counts.
    assert.strictEqual(
      stateOf([
        eventOf('submitted'),
        eventOf('queued', { attempt: 2 }),
        eventOf('accepted', { attempt: 2 }),
      ]),
      'accepted',
    );
    // A delivery event settles an unknown delivery, in either order.
    assert.strictEqual(stateOf([eventOf('delivered'), eventOf('delivery_unknown')]), 'delivered');
    assert.strictEqual(
      stateOf([eventOf('accepted'), eventOf('bounced'), eventOf('delivered')]),
      'bounced',
    );
    assert.strictEqual(stateOf([eventOf('delivered'), eventOf('complained')]), 'complained');
    // Of two as far, the later.
    assert.strictEqual(stateOf([eventOf('delivery_unknown'), eventOf('accepted')]), 'accepted');
    assert.strictEqual(stateOf([{ state: 'nonsense' }]), undefined);
    for (const state of ['delivered', 'bounced', 'complained', 'failed']) {
      assert.ok(isFinalState(state));
    }
    for (const state of ['queued', 'rendered', 'submitted', 'accepted', 'delivery_unknown']) {
      assert.ok(!isFinalState(state));
    }
  });

  it('should tell from delivery events the states that are states, not engagement', () => {
    const table = {
      accepted: 'accepted',
      deferred: 'accepted',
      delivered: 'delivered',
      bounced: 'bounced',
      complained: 'complained',
      rejected: 'failed',
      opened: undefined,
      clicked: undefined,
      unsubscribed: undefined,
      unknown: undefined,
    };
    for (const [type, state] of Object.entries(table)) {
      assert.strictEqual(stateOfDeliveryEvent({ type }), state, type);
    }
    assert.strictEqual(stateOfDeliveryEvent(undefined), undefined);
  });

  it('should make a delivery event an audit event of its message, the same each time', () => {
    const delivery = {
      provider: 'resend',
      type: 'bounced',
      id: 'evt_1',
      messageId: 're_1',
      rfcMessageId: '<m@example.com>',
      correlationId: 'job-1',
      recipient: 'bob@example.com',
      occurredAt: new Date('2026-10-18T10:00:00Z'),
      bounce: { kind: 'hard', code: '5.1.1' },
      tags: ['welcome'],
      metadata: { correlationId: 'job-1' },
      raw: {},
    };
    const audit = auditEventOfDeliveryEvent(delivery);
    assert.deepStrictEqual(audit, {
      id: audit.id,
      state: 'bounced',
      at: '2026-10-18T10:00:00.000Z',
      source: 'webhook',
      correlationId: 'job-1',
      attempt: 0,
      provider: 'resend',
      providerMessageId: 're_1',
      messageId: '<m@example.com>',
      tags: ['welcome'],
      deliveryEvent: { type: 'bounced', id: 'evt_1', bounce: { kind: 'hard', code: '5.1.1' } },
    });
    assert.match(audit.id, /^[0-9a-f-]{36}$/);
    assert.strictEqual(auditEventOfDeliveryEvent(delivery).id, audit.id);
    // No recipient goes into it.
    assert.doesNotMatch(JSON.stringify(audit), /bob@example\.com/);
    // Without a correlation id, the provider's id of the message; without a
    // time, now.
    const bare = auditEventOfDeliveryEvent(
      {
        provider: 'ses',
        type: 'delivered',
        id: 'e2',
        messageId: 'ses-1',
        tags: [],
        metadata: {},
        raw: {},
      },
      { now: () => Date.parse('2026-10-18T12:00:00Z') },
    );
    assert.deepStrictEqual(
      [bare.correlationId, bare.at, bare.tags],
      ['ses-1', '2026-10-18T12:00:00.000Z', undefined],
    );
    assert.strictEqual(auditEventOfDeliveryEvent({ ...delivery, type: 'opened' }), undefined);
    assert.strictEqual(
      auditEventOfDeliveryEvent({
        provider: 'x',
        type: 'delivered',
        id: 'e',
        tags: [],
        metadata: {},
      }),
      undefined,
    );
    const now = auditEventOfDeliveryEvent({
      provider: 'x',
      type: 'delivered',
      id: 'e',
      messageId: 'm',
      tags: [],
    });
    assert.ok(Date.parse(now.at) > 0);
  });

  it('should write an event once by its id in the memory sink, and bound what it holds', () => {
    const sink = createMemoryAuditSink({ maxEvents: 3 });
    sink.append(eventOf('queued'));
    sink.append(eventOf('queued'));
    sink.append(eventOf('rendered'));
    sink.append(eventOf('accepted', { correlationId: 'c2' }));
    assert.deepStrictEqual(
      sink.events.map((event) => event.state),
      ['queued', 'rendered', 'accepted'],
    );
    assert.strictEqual(sink.stateOf('c1'), 'rendered');
    assert.strictEqual(sink.eventsOf('c2').length, 1);
    sink.append(eventOf('submitted'));
    assert.deepStrictEqual(
      sink.events.map((event) => event.state),
      ['rendered', 'accepted', 'submitted'],
    );
    assert.ok(Object.isFrozen(sink.events[0]));
    sink.clear();
    assert.deepStrictEqual(sink.events, []);
    assert.strictEqual(sink.stateOf('c1'), undefined);
    assert.throws(() => sink.append({}), {
      code: 'ALX_ERR_INVALID_ARGUMENT',
      message: /has an id/,
    });
    assert.throws(() => createMemoryAuditSink({ maxEvents: 0 }), /maxEvents/);
    assert.strictEqual(createMemoryAuditSink().events.length, 0);
  });

  it('should write each state at its level in the logger sink', () => {
    const records = [];
    const logger = {};
    for (const level of ['debug', 'info', 'warn', 'error']) {
      logger[level] = (record, message) =>
        records.push([level, message, record.state, record.component]);
    }
    const sink = createLoggerAuditSink(logger, { levels: { accepted: 'warn' } });
    for (const state of [
      'queued',
      'rendered',
      'accepted',
      'failed',
      'delivery_unknown',
      'complained',
    ]) {
      sink.append(eventOf(state));
    }
    sink.append({ ...eventOf('queued'), state: 'other' });
    assert.deepStrictEqual(records, [
      ['info', 'message.queued', 'queued', 'audit'],
      ['debug', 'message.rendered', 'rendered', 'audit'],
      ['warn', 'message.accepted', 'accepted', 'audit'],
      ['error', 'message.failed', 'failed', 'audit'],
      ['warn', 'message.delivery_unknown', 'delivery_unknown', 'audit'],
      ['warn', 'message.complained', 'complained', 'audit'],
      ['info', 'message.other', 'other', 'audit'],
    ]);
    assert.throws(() => createLoggerAuditSink(), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /needs a logger/,
    });
    assert.throws(
      () => createLoggerAuditSink(logger, { levels: { failed: 'loud' } }),
      /level of failed/,
    );
  });

  it('should tell each of combined sinks, whatever another throws', async () => {
    const told = [];
    const ok = { append: (event) => told.push(['ok', event.state]) };
    const broken = {
      append: async () => {
        throw new Error('store down');
      },
    };
    const context = { transaction: 'tx' };
    const contexts = [];
    const spy = { append: (event, given) => contexts.push(given) };
    await combineAuditSinks(ok, spy).append(eventOf('queued'), context);
    assert.deepStrictEqual(contexts, [context]);
    await assert.rejects(combineAuditSinks(broken, ok).append(eventOf('rendered')), /store down/);
    assert.deepStrictEqual(told, [
      ['ok', 'queued'],
      ['ok', 'rendered'],
    ]);
    const twice = await combineAuditSinks(broken, broken)
      .append(eventOf('x'))
      .catch((error) => error);
    assert.ok(twice instanceof AggregateError);
    assert.strictEqual(twice.errors.length, 2);
    assert.throws(() => combineAuditSinks(ok, {}), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /has append/,
    });
  });

  it('should tell whether a sink holds an event, combined ones if any can', async () => {
    const memory = createMemoryAuditSink();
    memory.append({ id: 'e1', state: 'submitted', correlationId: 'c' });
    assert.deepStrictEqual([memory.has('e1'), memory.has('e2')], [true, false]);
    const blind = { append: () => {} };
    assert.strictEqual(combineAuditSinks(blind, blind).has, undefined);
    const combined = combineAuditSinks(blind, memory);
    assert.deepStrictEqual([await combined.has('e1'), await combined.has('e2')], [true, false]);
  });

  it('should send a batch to each sink, in one call where it can', async () => {
    const memory = createMemoryAuditSink();
    const appended = [];
    const single = { append: (event) => appended.push(event.id) };
    const event = (id) => ({ id, state: 'queued', correlationId: id });
    await combineAuditSinks(memory, single).appendMany([event('e1'), event('e2')]);
    assert.deepStrictEqual(
      memory.events.map((e) => e.id),
      ['e1', 'e2'],
    );
    assert.deepStrictEqual(appended, ['e1', 'e2']);
  });

  it('should rank the states of the channels between those of 1.2, which stores keep', () => {
    const { rankOf } = require('../../src/audit/states.js');
    assert.strictEqual(rankOf('sent'), 3.5);
    assert.strictEqual(rankOf('expired'), 4);
    assert.strictEqual(rankOf('read'), 4.5);
    // Sent to the carrier settles an unknown delivery, and comes after the accept.
    assert.strictEqual(stateOf([eventOf('sent'), eventOf('delivery_unknown')]), 'sent');
    assert.strictEqual(stateOf([eventOf('sent'), eventOf('accepted')]), 'sent');
    assert.strictEqual(stateOf([eventOf('delivered'), eventOf('sent')]), 'delivered');
    assert.strictEqual(stateOf([eventOf('read'), eventOf('delivered')]), 'read');
    assert.strictEqual(stateOf([eventOf('read'), eventOf('complained')]), 'complained');
    // An expiry is as far as a failure: of the two, the later.
    assert.strictEqual(stateOf([eventOf('failed'), eventOf('expired')]), 'expired');
    for (const state of ['read', 'expired']) assert.ok(isFinalState(state), state);
    assert.ok(!isFinalState('sent'));
  });

  it('should tell the states of a channel, and their channel, from its delivery events', () => {
    for (const type of ['sent', 'read', 'failed', 'expired']) {
      assert.strictEqual(stateOfDeliveryEvent({ type }), type);
    }
    assert.strictEqual(stateOfDeliveryEvent({ type: 'subscribed' }), undefined);
    const delivery = {
      provider: 'twilio',
      channel: 'sms',
      type: 'delivered',
      id: 'SM1:delivered',
      messageId: 'SM1',
      correlationId: 'job-1',
      tags: [],
      metadata: { correlationId: 'job-1' },
      raw: {},
    };
    assert.strictEqual(auditEventOfDeliveryEvent(delivery).channel, 'sms');
    // Email, and an event of 1.x without a channel, as the events of 1.2 were written.
    assert.strictEqual(
      'channel' in auditEventOfDeliveryEvent({ ...delivery, channel: 'email' }),
      false,
    );
    const { channel: _channel, ...unchanneled } = delivery;
    assert.strictEqual('channel' in auditEventOfDeliveryEvent(unchanneled), false);
  });

  it('should write the states of the channels at their levels in the logger sink', () => {
    const records = [];
    const logger = {};
    for (const level of ['info', 'warn']) {
      logger[level] = (record, message) => records.push([level, message, record.channel]);
    }
    const sink = createLoggerAuditSink(logger);
    for (const state of ['sent', 'read']) sink.append({ ...eventOf(state), channel: 'sms' });
    // An event of 1.x, which names no channel, is of email.
    sink.append(eventOf('expired'));
    // Before: every record was mail.<state>, without the channel.
    assert.deepStrictEqual(records, [
      ['info', 'message.sent', 'sms'],
      ['info', 'message.read', 'sms'],
      ['warn', 'message.expired', 'email'],
    ]);
  });
});
