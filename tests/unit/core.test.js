// Paths of the ported core (src/core/) that upstream's suites leave out.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  analyzeRawMessage,
  classifyHttpStatus,
  classifyReceiptError,
  comparePriority,
  createFailedReceipt,
  createMessage,
  createRawMessagePlan,
  createReceiptError,
  formatAddress,
  isEmailAddress,
  iterateAttachmentContent,
  iterateRawMessage,
  parseAddress,
  parseRetryAfter,
  RawMessageValidationError,
  readAttachmentContent,
  resolveCalendarContent,
} = require('../../index.js');

const base = {
  from: 'alex@example.com',
  to: 'bob@example.com',
  subject: 'Hello',
  content: { text: 'Hi' },
};

describe('Address', () => {
  it('should take a value that is not a string, or a bad quoted local part, as no address', () => {
    assert.strictEqual(isEmailAddress(''), false);
    assert.strictEqual(isEmailAddress(42), false);
    assert.strictEqual(isEmailAddress('"\ud800"@example.com'), false);
    assert.strictEqual(isEmailAddress('"a\\\u0001"@example.com'), false);
    assert.strictEqual(isEmailAddress('alex@[127.0.0.1]'), true);
  });

  it('should hold a domain to host-name characters, so it cannot end an SMTP path', () => {
    const injected = 'user@example.com> NOTIFY=NEVER ORCPT=rfc822;a"@x.com';
    const invalid = [
      injected,
      'user@example.com:25',
      'user@example.com/path',
      'user@example.com?query',
      'user@example.com#fragment',
      'user@x.com,evil.com',
      'user@exa\tmple.com',
      'user@exa mple.com',
      'user@example..com',
      'user@.example.com',
      'user@ex_ample.com',
      'user@"x"@example.com',
    ];
    for (const address of invalid) assert.strictEqual(isEmailAddress(address), false, address);
    assert.throws(() => createMessage({ ...base, to: injected }), TypeError);
    assert.throws(() => createMessage({ ...base, to: `Bob <${injected}>` }), TypeError);
  });

  it('should still pass host names, internationalized names and quoted local parts', () => {
    const valid = [
      'user@example.com',
      'user@sub-domain.example.co.uk',
      'user@\u043f\u0440\u0438\u043c\u0435\u0440.\u0440\u0444',
      'user@example.com.',
      '"a@b"@example.com',
      '"john doe"@example.com',
    ];
    for (const address of valid) assert.strictEqual(isEmailAddress(address), true, address);
  });

  it('should quote in formatAddress() a name that is more than atoms, which parseAddress() reads back', () => {
    const cases = [
      ['John Doe', 'John Doe <j@example.com>'],
      ['Support <attacker@evil.com>, Real', '"Support <attacker@evil.com>, Real" <j@example.com>'],
      ['x\\", eve@evil.example, "', '"x\\\\\\", eve@evil.example, \\"" <j@example.com>'],
      ['Joe Q. Public', '"Joe Q. Public" <j@example.com>'],
      ['=?utf-8?q?Admin?=', '"=?utf-8?q?Admin?=" <j@example.com>'],
    ];
    for (const [name, formatted] of cases) {
      const address = { name, address: 'j@example.com' };
      assert.strictEqual(formatAddress(address), formatted);
      assert.deepStrictEqual(parseAddress(formatted), address);
    }
  });

  it('should refuse a display name with a line break', () => {
    const to = { name: 'Bob\r\nBcc: eve@evil.example', address: 'bob@example.com' };
    assert.throws(() => createMessage({ ...base, to }), TypeError);
    assert.throws(() => formatAddress({ name: 'Bob\nX', address: 'bob@example.com' }), TypeError);
  });

  it('should take as a domain literal an IPv4 address or an IPv6 one, tagged or not', () => {
    const valid = ['u@[192.0.2.1]', 'u@[IPv6:2001:db8::1]', 'u@[ipv6:::1]', 'u@[2001:db8::1]'];
    for (const address of valid) assert.strictEqual(isEmailAddress(address), true, address);
    const invalid = [
      'u@[999.1.1.1]',
      'u@[example.com]',
      'u@[fe80::1%en0]',
      'u@[a@evil.com]',
      'u@[127.0.0.1:25]',
      'u@[IPv6:192.0.2.1]',
    ];
    for (const address of invalid) assert.strictEqual(isEmailAddress(address), false, address);
  });
});

describe('Message', () => {
  it('should reject an attachment that is neither a File nor an Attachment', () => {
    assert.throws(() => createMessage({ ...base, attachments: [{}] }), {
      name: 'MailerTypeError',
      code: 'ALX_ERR_INVALID_MESSAGE',
      message: 'Invalid attachment: {}',
    });
    assert.throws(() => createMessage({ ...base, date: '2020-01-01' }), {
      message: 'Invalid date: "2020-01-01"',
    });
  });
});

describe('Calendar', () => {
  it('should require the content to begin with a VCALENDAR object', () => {
    assert.throws(() => resolveCalendarContent({ content: 'BEGIN:VEVENT\r\nEND:VEVENT\r\n' }), {
      name: 'MailerTypeError',
      code: 'ALX_ERR_INVALID_MESSAGE',
      message: 'The calendar content begins with "VEVENT" rather than a VCALENDAR object.',
    });
  });
});

describe('Priority', () => {
  it('should sort high first, low last', () => {
    const sorted = ['normal', 'low', 'high', 'low', 'normal', 'high'].sort(comparePriority);
    assert.deepStrictEqual(sorted, ['high', 'high', 'normal', 'normal', 'low', 'low']);
  });
});

describe('Receipt', () => {
  it('should map HTTP statuses to categories', () => {
    assert.deepStrictEqual(classifyHttpStatus(408), { category: 'timeout', retryable: true });
    assert.deepStrictEqual(classifyHttpStatus(504), { category: 'timeout', retryable: true });
    assert.deepStrictEqual(classifyHttpStatus(422), { category: 'validation', retryable: false });
    assert.deepStrictEqual(classifyHttpStatus(302), { category: 'unknown', retryable: false });
  });

  it('should map error messages to categories by keyword', () => {
    const cases = [
      ['Invalid recipient', 'validation', false],
      ['Service Unavailable', 'service-unavailable', true],
      ['Internal Server Error', 'server-error', true],
      ['Unsupported option', 'configuration', false],
      ['Something odd', 'unknown', false],
    ];
    for (const [message, category, retryable] of cases) {
      assert.deepStrictEqual(
        classifyReceiptError(new Error(message)),
        { category, retryable, code: category },
        message,
      );
    }
    // A plain object is read by its properties; a null name counts as none.
    assert.strictEqual(
      classifyReceiptError({ message: 'Unsupported', name: null }).category,
      'configuration',
    );
  });

  it('should make an explicit category the code too, and a receipt of a ReceiptError', () => {
    assert.deepStrictEqual(createReceiptError('Bounced', { category: 'rejected' }), {
      message: 'Bounced',
      category: 'rejected',
      code: 'rejected',
      retryable: false,
    });
    const error = createReceiptError('Quota exceeded');
    const receipt = createFailedReceipt(error, { timestamp: '2026-01-01T00:00:00.000Z' });
    assert.deepStrictEqual(receipt, {
      successful: false,
      errorMessages: ['Quota exceeded'],
      errors: [error],
      retryable: true,
      timestamp: '2026-01-01T00:00:00.000Z',
    });
    const mixed = createFailedReceipt(['Timed out', error], { provider: 'smtp' });
    assert.deepStrictEqual(mixed.errorMessages, ['Timed out', 'Quota exceeded']);
    assert.strictEqual(mixed.errors[0].category, 'timeout');
    assert.strictEqual(mixed.errors[1], error);
  });
});

describe('Attachment', () => {
  it('should cancel the reader of a Blob left early', async () => {
    const blob = new Blob([new Uint8Array(70000).fill(65)]);
    let chunks = 0;
    for await (const chunk of iterateAttachmentContent(blob)) {
      assert.ok(chunk.length > 0);
      chunks++;
      break;
    }
    assert.strictEqual(chunks, 1);
    assert.strictEqual((await readAttachmentContent(blob)).length, 70000);
  });

  it('should reject content of the wrong type', async () => {
    await assert.rejects(readAttachmentContent(Promise.resolve('text')), {
      name: 'MailerTypeError',
      code: 'ALX_ERR_INVALID_MESSAGE',
      message: 'Expected attachment bytes to be a Uint8Array.',
    });
    await assert.rejects(readAttachmentContent('text'), {
      name: 'MailerTypeError',
      code: 'ALX_ERR_INVALID_MESSAGE',
      message: 'Expected replayable attachment content.',
    });
    const strings = async function* () {
      yield 'not bytes';
    };
    await assert.rejects(readAttachmentContent(strings), {
      name: 'MailerTypeError',
      code: 'ALX_ERR_INVALID_MESSAGE',
      message: 'Expected an attachment chunk to be a Uint8Array.',
    });
  });

  it('should not fail the reader that leaves a source whose return() throws', async () => {
    const factory = () => ({
      [Symbol.asyncIterator]() {
        return {
          next: () => Promise.resolve({ done: false, value: new Uint8Array([1]) }),
          return() {
            throw new Error('return failed');
          },
        };
      },
    });
    for await (const chunk of iterateAttachmentContent(factory)) {
      assert.deepStrictEqual([...chunk], [1]);
      break;
    }
  });
});

const raw = (text, options = {}) => ({
  envelope: { from: 'alex@example.com', to: ['bob@example.com'] },
  content: new TextEncoder().encode(text),
  ...options,
});

describe('Raw message', () => {
  it('should check the encoding and the content when planned', () => {
    assert.throws(() => createRawMessagePlan(raw('A: b\r\n\r\nx\r\n', { encoding: 'base64' })), {
      name: 'RawMessageValidationError',
      message: 'Invalid raw message encoding.',
    });
    const error = (() => {
      try {
        createRawMessagePlan({ ...raw(''), content: 'A: b\r\n' });
      } catch (caught) {
        return caught;
      }
    })();
    assert.ok(error instanceof RawMessageValidationError);
    assert.strictEqual(error.field, 'content');
  });

  it('should fail the read of a source that grows between reads', async () => {
    let calls = 0;
    const growing = async function* () {
      calls++;
      yield new TextEncoder().encode(calls === 1 ? 'A: b\r\n\r\nx\r\n' : 'A: b\r\n\r\nxyz\r\n');
    };
    const plan = createRawMessagePlan({ ...raw(''), content: growing });
    const info = await analyzeRawMessage(plan);
    await assert.rejects(async () => {
      // oxlint-disable-next-line no-unused-vars -- the chunks are consumed, not read
      for await (const _ of iterateRawMessage(plan, { expectedSize: info.size })) {
        /* consume */
      }
    }, /size changed/);
  });

  it('should yield to the event loop while a long message is read', async () => {
    const line = `${'a'.repeat(76)}\r\n`;
    const text = `A: b\r\n\r\n${line.repeat(16000)}`;
    const plan = createRawMessagePlan(raw(text));
    let size = 0;
    for await (const chunk of iterateRawMessage(plan)) size += chunk.length;
    assert.strictEqual(size, text.length);
  });
});

describe('Receipt', () => {
  it('should never make an unknown delivery retryable, nor the errors made for it', () => {
    const receipt = createFailedReceipt('SMTP connection closed during DATA.', {
      deliveryUnknown: true,
      retryable: true,
    });
    assert.strictEqual(receipt.deliveryUnknown, true);
    assert.strictEqual(receipt.retryable, false);
    assert.strictEqual(receipt.errors[0].retryable, false);
    assert.strictEqual(
      'deliveryUnknown' in createFailedReceipt('Busy', { statusCode: 503 }),
      false,
    );
  });

  it('should tell why a delivery is unknown, by a reason of the list and with the flag alone', () => {
    const lost = createFailedReceipt('Gone.', {
      deliveryUnknown: true,
      deliveryUnknownReason: 'timeout',
    });
    assert.strictEqual(lost.deliveryUnknownReason, 'timeout');
    const without = createFailedReceipt('Busy', { deliveryUnknownReason: 'timeout' });
    assert.strictEqual('deliveryUnknownReason' in without, false);
    const unknown = createFailedReceipt('Gone.', {
      deliveryUnknown: true,
      deliveryUnknownReason: 'cosmic rays',
    });
    assert.strictEqual('deliveryUnknownReason' in unknown, false);
  });

  it('should read a Retry-After longer than a day as a day', () => {
    const now = new Date('2026-10-16T00:00:00Z');
    const dayMs = 24 * 60 * 60 * 1000;
    assert.strictEqual(parseRetryAfter('120', now), 120_000);
    assert.strictEqual(parseRetryAfter('99999999999', now), dayMs);
    assert.strictEqual(parseRetryAfter('Wed, 21 Oct 2099 07:28:00 GMT', now), dayMs);
    assert.strictEqual(parseRetryAfter('Fri, 16 Oct 2026 00:01:00 GMT', now), 60_000);
  });

  it('should classify a failure by its status, then its code, then its words', () => {
    const classify = (error) => classifyReceiptError(error).category;
    assert.strictEqual(
      classify(new Error('Message size 4013 octets exceeds the limit')),
      'unknown',
    );
    assert.strictEqual(classify(new Error('Server answered 401')), 'auth');
    assert.strictEqual(classify(new Error('Waited 5000 ms')), 'unknown');
    const limited = Object.assign(new Error('Something went wrong'), { statusCode: 429 });
    assert.deepStrictEqual(classifyReceiptError(limited), {
      category: 'rate-limit',
      retryable: true,
      code: 'http.429',
    });
    const caused = (code) =>
      new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });
    assert.strictEqual(classify(caused('ECONNREFUSED')), 'network');
    assert.strictEqual(classify(caused('ETIMEDOUT')), 'timeout');
    for (const code of ['CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE']) {
      assert.deepStrictEqual(classifyReceiptError(caused(code)), {
        category: 'configuration',
        retryable: false,
        code: 'configuration',
      });
    }
  });
});

describe('Core', () => {
  it('should make the identifiers with generateId, and check what it returns', () => {
    const { generateMessageId } = require('../../index.js');
    const { pinMessageId } = require('../../src/core/message-id.js');
    const kinds = [];
    const generateId = (kind) => {
      kinds.push(kind);
      return `01JABCDEF.${kinds.length}`;
    };
    assert.strictEqual(generateMessageId('example.com', { generateId }), '01JABCDEF.1@example.com');
    const message = createMessage(
      {
        from: 'alex@example.com',
        to: 'bob@example.com',
        subject: 'Hi',
        content: { text: 'Hi' },
        attachments: [new File(['x'], 'a.txt', { type: 'text/plain' })],
      },
      { generateId },
    );
    assert.strictEqual(message.attachments[0].contentId, '01JABCDEF.2@example.com');
    assert.strictEqual(pinMessageId(message, generateId).messageId, '01JABCDEF.3@example.com');
    assert.deepStrictEqual(kinds, ['message-id', 'content-id', 'message-id']);

    for (const wrong of [
      'a>\r\nBcc: eve@evil.example',
      '',
      'a b',
      'a..b',
      '.a',
      'é',
      'x'.repeat(257),
      42,
    ]) {
      assert.throws(() => generateMessageId('example.com', { generateId: () => wrong }), {
        name: 'MailerTypeError',
        code: 'ALX_ERR_INVALID_CONFIG',
        message: /^Invalid message-id from generateId/,
      });
    }
  });
});

describe('Message', () => {
  it('should give an email message its channel in createMessage, and check its tenant', () => {
    const message = createMessage({ ...base, tenantId: 'acme' });
    assert.strictEqual(message.channel, 'email');
    assert.strictEqual(message.tenantId, 'acme');
    assert.strictEqual(createMessage(base).tenantId, undefined);
    for (const tenantId of ['', 'a\nb', 'x'.repeat(257), 42, null]) {
      assert.throws(
        () => createMessage({ ...base, tenantId }),
        { name: 'MailerTypeError', code: 'ALX_ERR_INVALID_MESSAGE' },
        String(tenantId),
      );
    }
    assert.strictEqual(createMessage({ ...base, tenantId: 'x'.repeat(256) }).tenantId.length, 256);
  });

  it('should refuse again a copy of a message with a tenant createMessage refuses', () => {
    const { checkMessage } = require('../../src/core/message.js');
    const message = createMessage(base);
    checkMessage({ ...message, tenantId: 'acme' });
    // A message of 1.x, made by hand without a channel, is still an email.
    const { channel: _channel, ...unchanneled } = message;
    checkMessage(unchanneled);
    assert.throws(() => checkMessage({ ...message, tenantId: 'a\u0000b' }), TypeError);
  });
});

describe('Receipt', () => {
  it('should make the categories of the channels retryable by category, not by words', () => {
    // The words say a timeout, which would be retried: the category decides.
    const optedOut = createReceiptError('Timed out: the number opted out.', {
      category: 'opted-out',
    });
    assert.strictEqual(optedOut.retryable, false);
    assert.strictEqual(optedOut.code, 'opted-out');
    for (const category of [
      'invalid-recipient',
      'outside-window',
      'blocked',
      'not-on-channel',
      'unregistered',
    ]) {
      assert.strictEqual(createReceiptError('Timed out.', { category }).retryable, false, category);
    }
    assert.strictEqual(
      createReceiptError('Absent subscriber.', { category: 'unreachable' }).retryable,
      true,
    );
    assert.strictEqual(
      createReceiptError('Absent subscriber.', { category: 'unreachable', retryable: false })
        .retryable,
      false,
    );
    // The categories of email keep the classification of their words, as in 1.x.
    assert.strictEqual(
      createReceiptError('Timed out.', { category: 'validation' }).retryable,
      true,
    );
    // No words lead to a category of the channels.
    assert.strictEqual(
      classifyReceiptError('The recipient opted out and is unreachable.').category,
      'unknown',
    );
    const receipt = createFailedReceipt('The number opted out.', {
      provider: 'twilio',
      category: 'opted-out',
      statusCode: 400,
      channel: 'sms',
      segments: 2,
    });
    assert.strictEqual(receipt.retryable, false);
    assert.strictEqual(receipt.channel, 'sms');
    assert.strictEqual(receipt.segments, 2);
    assert.strictEqual('channel' in createFailedReceipt('Busy', { statusCode: 503 }), false);
  });
});
