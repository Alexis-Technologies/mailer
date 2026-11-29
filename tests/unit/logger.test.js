// What ./logger adds to the port of @upyo/logtape: the logger is checked when
// the transport is made, and a real pino logger takes the calls as they are.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { Writable } = require('node:stream');
const pino = require('pino');
const { createMessage } = require('../../index.js');
const { LoggerTransport } = require('../../src/logger/index.js');

const message = () =>
  createMessage({
    from: 'alex@example.com',
    to: 'bob@example.com',
    subject: 'Hello',
    content: { text: 'Hi' },
  });
const methods = (...levels) => Object.fromEntries(levels.map((level) => [level, () => {}]));

describe('Logger', () => {
  it('should refuse a missing logger, an unknown level or a missing method', () => {
    assert.throws(() => new LoggerTransport(), {
      name: 'MailerTypeError',
      code: 'ALX_ERR_INVALID_CONFIG',
      message: 'Expected a logger: an object with a method per level, such as a pino logger.',
    });
    assert.throws(() => new LoggerTransport({ logger: 'pino' }), TypeError);
    const logger = methods('debug', 'info', 'error');
    assert.throws(() => new LoggerTransport({ logger, levels: { sent: 'warning' } }), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message:
        'Expected levels.sent to be one of trace, debug, info, warn, error, fatal: "warning"',
    });
    assert.throws(() => new LoggerTransport({ logger, levels: { failed: 'fatal' } }), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: 'Expected the logger to have a fatal() method for levels.failed.',
    });
    assert.strictEqual(new LoggerTransport({ logger }).id, 'logger');
  });

  it('should record the lifecycle in a pino logger, with the error serialized', async () => {
    const lines = [];
    const destination = new Writable({
      write(chunk, encoding, callback) {
        lines.push(JSON.parse(chunk));
        callback();
      },
    });
    const logger = pino({ level: 'debug', base: undefined, timestamp: false }, destination);
    const error = new TypeError('Connection refused.');
    const base = {
      id: 'base',
      send: async () => {
        throw error;
      },
      async *sendMany() {},
    };
    const transport = new LoggerTransport({ transport: base, logger });
    await assert.rejects(transport.send(message()), error);

    assert.deepStrictEqual(
      lines.map(({ level, msg, event }) => [level, msg, event]),
      [
        [20, 'Sending message.', 'message.sending'],
        [50, 'Failed to send message: TypeError: Connection refused.', 'message.failed'],
      ],
    );
    assert.strictEqual(lines[1].err.type, 'TypeError');
    assert.strictEqual(lines[1].err.message, 'Connection refused.');
    assert.match(lines[1].err.stack, /TypeError: Connection refused\./);
    assert.strictEqual(lines[1].transportId, 'base');
  });

  it('should log a failure without addresses, unless the message is recorded', async () => {
    const failure = {
      successful: false,
      errorMessages: ['RCPT TO failed for bob@example.com: 550 No such user'],
      errors: [
        {
          message: 'RCPT TO failed for bob@example.com: 550 No such user',
          category: 'rejected',
          retryable: false,
          providerDetails: { response: '550 <bob@example.com> No such user' },
        },
      ],
      retryable: false,
    };
    const transport = { id: 'smtp', send: async () => failure, async *sendMany() {} };
    for (const recordMessage of [undefined, 'properties']) {
      const calls = [];
      const logger = {
        debug: () => {},
        info: () => {},
        warn: () => {},
        error: (properties) => calls.push(properties),
      };
      await new LoggerTransport({ logger, transport, recordMessage }).send(message());
      const logged = JSON.stringify(calls[0]);
      assert.strictEqual(logged.includes('bob@example.com'), recordMessage !== undefined, logged);
      if (recordMessage === undefined) {
        assert.deepStrictEqual(calls[0].errorMessages, [
          'RCPT TO failed for [REDACTED]: 550 No such user',
        ]);
        assert.strictEqual(calls[0].errors[0].providerDetails, undefined);
        assert.strictEqual(calls[0].errors[0].category, 'rejected');
      }
    }
  });

  it('should log a retry of the wrapped transport, which still reaches onRetry', async () => {
    const calls = [];
    const logger = {};
    for (const level of ['debug', 'info', 'warn', 'error']) {
      logger[level] = (properties, text) => calls.push({ level, text, properties });
    }
    const busy = Object.assign(new Error('Mailbox of bob@example.com is busy'), {
      statusCode: 503,
    });
    const base = {
      id: 'base',
      send: async (_message, options) => {
        options.onRetry({ attempt: 1, delayMilliseconds: 250, error: busy });
        return { successful: true, messageId: 'm1' };
      },
      async *sendMany(messages, options) {
        for await (const sent of messages) yield await base.send(sent, options);
      },
    };
    const heard = [];
    const transport = new LoggerTransport({ transport: base, logger });
    await transport.send(message(), { onRetry: (event) => heard.push(event.attempt) });
    for await (const receipt of transport.sendMany([message()])) {
      assert.strictEqual(receipt.successful, true);
    }

    assert.deepStrictEqual(heard, [1]);
    const retries = calls.filter((call) => call.properties.event === 'message.retrying');
    assert.strictEqual(retries.length, 2);
    assert.strictEqual(retries[0].level, 'warn');
    assert.strictEqual(retries[0].text, 'Retrying message.');
    assert.strictEqual(retries[0].properties.operation, 'send');
    assert.strictEqual(retries[0].properties.recipientCount, 1);
    assert.strictEqual(retries[1].properties.operation, 'sendMany');
    assert.strictEqual(retries[1].properties.recipientCount, undefined);
    for (const retry of retries) {
      assert.strictEqual(retry.properties.attempt, 1);
      assert.strictEqual(retry.properties.delayMilliseconds, 250);
      assert.strictEqual(retry.properties.statusCode, 503);
      assert.strictEqual(retry.properties.errorMessage, 'Error: Mailbox of [REDACTED] is busy');
    }

    const minimal = methods('debug', 'info', 'error');
    assert.throws(() => new LoggerTransport({ transport: base, logger: minimal }), {
      message: 'Expected the logger to have a warn() method for levels.retrying.',
    });
    assert.strictEqual(
      new LoggerTransport({ transport: base, logger: minimal, levels: { retrying: 'info' } }).id,
      'base',
    );
  });

  it('should lose no receipt and stop no send when the logger throws', async (t) => {
    const warnings = t.mock.method(process, 'emitWarning', () => {});
    const broken = () => {
      throw new Error('Log sink is down');
    };
    const logger = { debug: broken, info: broken, warn: broken, error: broken };
    let sent = 0;
    const base = {
      id: 'base',
      send: async () => {
        sent++;
        return { successful: true, messageId: 'm1' };
      },
      async *sendMany(messages) {
        for await (const sentMessage of messages) yield await base.send(sentMessage);
      },
    };
    const transport = new LoggerTransport({ transport: base, logger });
    assert.deepStrictEqual(await transport.send(message()), { successful: true, messageId: 'm1' });
    for await (const receipt of transport.sendMany([message()])) {
      assert.strictEqual(receipt.successful, true);
    }
    assert.strictEqual(sent, 2);
    assert.ok(warnings.mock.callCount() >= 4);
    assert.deepStrictEqual(warnings.mock.calls[0].arguments, [
      'The logger of LoggerTransport threw: Error: Log sink is down',
      { code: 'MAILER_LOGGER_FAILED' },
    ]);
  });

  it('should make the message ID of a log-only receipt with generateId', async () => {
    const logger = { debug: () => {}, info: () => {}, error: () => {} };
    const transport = new LoggerTransport({ logger, generateId: () => '01JLOG' });
    assert.strictEqual((await transport.send(message())).messageId, 'logger-01JLOG');
  });

  it('should say so at the top of the line of a failure of unknown delivery', async () => {
    // Before: it was only inside the receipt of the line.
    const lines = [];
    const logger = { ...methods('debug', 'info', 'warn'), error: (fields) => lines.push(fields) };
    const unknown = {
      successful: false,
      errorMessages: ['The request timed out after it went out.'],
      deliveryUnknown: true,
    };
    const transport = new LoggerTransport({
      transport: { id: 'p', send: async () => unknown },
      logger,
    });
    await transport.send(message());
    assert.strictEqual(lines[0].event, 'message.failed');
    assert.strictEqual(lines[0].deliveryUnknown, true);
    const known = new LoggerTransport({
      transport: { id: 'p', send: async () => ({ successful: false, errorMessages: ['no'] }) },
      logger,
    });
    await known.send(message());
    assert.strictEqual('deliveryUnknown' in lines[1], false);
  });

  it('should log a message of a channel with its channel and counts, not its recipient', async () => {
    const { createChannelMessage } = require('../../src/channels/index.js');
    const records = [];
    const record = (level) => (properties, text) => records.push({ level, properties, text });
    const logger = {
      debug: record('debug'),
      info: record('info'),
      warn: record('warn'),
      error: record('error'),
    };
    const telegram = createChannelMessage({
      channel: 'telegram',
      to: 987654321,
      text: 'Your code is 1234',
      buttons: [{ type: 'url', text: 'Open', url: 'https://example.com/' }],
    });
    const failing = {
      id: 'telegram',
      send: async (_message, options) => {
        options.onRetry({
          attempt: 1,
          delayMilliseconds: 10,
          error: new Error('Bad Request: chat 987654321 not found'),
        });
        return {
          successful: false,
          errorMessages: ['Forbidden: bot was blocked by the user 987654321, +380671234567'],
          errors: [
            { message: 'chat 987654321', category: 'blocked', providerDetails: { chat: 1 } },
          ],
          retryable: false,
        };
      },
    };
    // Before: the properties read the recipients of email and threw.
    await new LoggerTransport({ logger, transport: failing }).send(telegram);
    assert.deepStrictEqual(
      records.map((entry) => [entry.properties.event, entry.text]),
      [
        ['message.sending', 'Sending message.'],
        ['message.retrying', 'Retrying message.'],
        ['message.failed', 'Failed to send message.'],
      ],
    );
    const {
      event: _event,
      operation: _operation,
      transportId: _id,
      ...sending
    } = records[0].properties;
    assert.deepStrictEqual(sending, {
      channel: 'telegram',
      recipientCount: 1,
      mediaCount: 0,
      buttonCount: 1,
      hasTemplate: false,
      hasPayload: false,
      priority: 'normal',
    });
    // The recipient, a chat id no phone number, is redacted as it is written.
    assert.strictEqual(
      records[1].properties.errorMessage,
      'Error: Bad Request: chat [REDACTED] not found',
    );
    assert.deepStrictEqual(records[2].properties.errorMessages, [
      'Forbidden: bot was blocked by the user [REDACTED], [REDACTED]',
    ]);
    assert.strictEqual(records[2].properties.errors[0].message, 'chat [REDACTED]');
    assert.strictEqual(records[2].properties.errors[0].providerDetails, undefined);
    assert.ok(!JSON.stringify(records).includes('987654321'));

    // Inline, the text of the message follows the line; an email names its channel.
    records.length = 0;
    const inline = new LoggerTransport({ logger, recordMessage: 'inline' });
    await inline.send(telegram);
    await inline.send(createChannelMessage({ channel: 'slack', payload: { blocks: [] } }));
    await inline.send(message());
    assert.deepStrictEqual(
      records.map((entry) => [entry.properties.channel, entry.text]),
      [
        ['telegram', 'Sending message.\n\nYour code is 1234'],
        ['telegram', 'Message sent.\n\nYour code is 1234'],
        ['slack', 'Sending message.'],
        ['slack', 'Message sent.'],
        ['email', 'Sending message.\n\nSubject: Hello\n\nHi'],
        ['email', 'Message sent.\n\nSubject: Hello\n\nHi'],
      ],
    );
    assert.strictEqual(records[0].properties.message, telegram);
    assert.strictEqual(records[2].properties.hasPayload, true);
  });

  it('should log the id of a message of a channel without the recipient it names', async () => {
    // Before: Telegram's id, `<chat>:<message>`, was logged whole, the chat id
    // the failures of the same message are redacted of.
    const { createChannelMessage } = require('../../src/channels/index.js');
    const records = [];
    const logger = {
      info: (properties) => records.push(properties),
      debug: () => {},
      warn: () => {},
      error: () => {},
    };
    const telegram = createChannelMessage({ channel: 'telegram', to: 987654321, text: 'Hi' });
    const transport = {
      id: 'telegram',
      send: async () => ({ successful: true, messageId: '987654321:42', provider: 'telegram' }),
    };
    await new LoggerTransport({ logger, transport }).send(telegram);
    const sent = records.find((entry) => entry.event === 'message.sent');
    assert.strictEqual(sent.messageId, '[REDACTED]:42');
    assert.strictEqual(sent.receipt.messageId, '[REDACTED]:42');
    // With recordMessage, and for an email, as it is.
    records.length = 0;
    await new LoggerTransport({ logger, transport, recordMessage: true }).send(telegram);
    assert.strictEqual(
      records.find((entry) => entry.event === 'message.sent').messageId,
      '987654321:42',
    );
    records.length = 0;
    const mail = {
      id: 'p',
      send: async () => ({ successful: true, messageId: '<1@ses.example.com>' }),
    };
    await new LoggerTransport({ logger, transport: mail }).send(message());
    assert.strictEqual(
      records.find((entry) => entry.event === 'message.sent').messageId,
      '<1@ses.example.com>',
    );
  });
});
