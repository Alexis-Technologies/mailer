// Ported from upyo v0.7.0 (packages/lettermint/src/message-converter.test.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const { createMessage } = require('../../src/core/message.js');
const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { createLettermintConfig } = require('../../src/lettermint/config.js');
const {
  convertMessage,
  generateIdempotencyKey,
} = require('../../src/lettermint/message-converter.js');

const baseConfig = createLettermintConfig({ apiToken: 'test-token' });

const createBaseMessage = (overrides = {}) => {
  return {
    sender: { address: 'sender@example.com' },
    recipients: [{ address: 'recipient@example.com' }],
    ccRecipients: [],
    bccRecipients: [],
    replyRecipients: [],
    subject: 'Test Subject',
    content: { text: 'Test content' },
    attachments: [],
    priority: 'normal',
    tags: [],
    headers: new Headers(),
    ...overrides,
  };
};

describe('convertMessage', () => {
  it('should convert a basic text message', async () => {
    const result = await convertMessage(createBaseMessage(), baseConfig);

    assert.equal(result.from, 'sender@example.com');
    assert.deepEqual(result.to, ['recipient@example.com']);
    assert.equal(result.subject, 'Test Subject');
    assert.equal(result.text, 'Test content');
    assert.equal(result.html, undefined);
  });

  it('should format addresses with names', async () => {
    const result = await convertMessage(
      createBaseMessage({
        sender: { address: 'sender@example.com', name: 'Sender Name' },
        recipients: [
          {
            address: 'recipient@example.com',
            name: 'Recipient "Name"',
          },
        ],
      }),
      baseConfig,
    );

    assert.equal(result.from, '"Sender Name" <sender@example.com>');
    assert.deepEqual(result.to, ['"Recipient \\"Name\\"" <recipient@example.com>']);
  });

  it('should escape backslashes in address display names', async () => {
    const result = await convertMessage(
      createBaseMessage({
        sender: {
          address: 'sender@example.com',
          name: String.raw`Sender \ "Name"`,
        },
      }),
      baseConfig,
    );

    assert.equal(result.from, String.raw`"Sender \\ \"Name\"" <sender@example.com>`);
  });

  it('should convert HTML content with text alternative', async () => {
    const result = await convertMessage(
      createBaseMessage({
        content: { html: '<h1>Hello</h1>', text: 'Hello' },
      }),
      baseConfig,
    );

    assert.equal(result.html, '<h1>Hello</h1>');
    assert.equal(result.text, 'Hello');
  });

  it('should handle CC, BCC, and reply-to recipients', async () => {
    const result = await convertMessage(
      createBaseMessage({
        ccRecipients: [{ address: 'cc@example.com' }],
        bccRecipients: [{ address: 'bcc@example.com' }],
        replyRecipients: [{ address: 'reply@example.com' }],
      }),
      baseConfig,
    );

    assert.deepEqual(result.cc, ['cc@example.com']);
    assert.deepEqual(result.bcc, ['bcc@example.com']);
    assert.deepEqual(result.reply_to, ['reply@example.com']);
  });

  it('should apply Lettermint defaults from config', async () => {
    const config = createLettermintConfig({
      apiToken: 'test-token',
      route: 'transactional',
      tag: 'welcome',
      metadata: {
        user_id: '123',
        campaign_id: 'welcome-2026',
      },
      settings: {
        trackOpens: false,
        trackClicks: true,
      },
    });

    const result = await convertMessage(createBaseMessage(), config);

    assert.equal(result.route, 'transactional');
    assert.equal(result.tag, 'welcome');
    assert.deepEqual(result.metadata, {
      user_id: '123',
      campaign_id: 'welcome-2026',
    });
    assert.deepEqual(result.settings, {
      track_opens: false,
      track_clicks: true,
    });
  });

  it('should let a single message tag override config tag', async () => {
    const config = createLettermintConfig({
      apiToken: 'test-token',
      tag: 'default-tag',
    });

    const result = await convertMessage(createBaseMessage({ tags: ['message-tag'] }), config);

    assert.equal(result.tag, 'message-tag');
  });

  it('should reject messages with multiple tags', async () => {
    await assert.rejects(
      () => convertMessage(createBaseMessage({ tags: ['one', 'two'] }), baseConfig),
      {
        // Changed after the port: a MailerRangeError with its code.
        name: 'MailerRangeError',
        code: 'ALX_ERR_UNSUPPORTED',
        message: 'Lettermint supports at most one tag per message.',
      },
    );
  });

  it('should convert priority and custom headers', async () => {
    const headers = new Headers();
    headers.set('X-Custom-Header', 'custom-value');
    headers.set('Subject', 'ignored');

    const result = await convertMessage(
      createBaseMessage({
        priority: 'high',
        headers,
      }),
      baseConfig,
    );

    assert.deepEqual(result.headers, {
      'X-Priority': '1',
      'x-custom-header': 'custom-value',
    });
  });

  it('should convert attachments to base64 with inline content IDs', async () => {
    const result = await convertMessage(
      createBaseMessage({
        attachments: [
          {
            filename: 'hello.txt',
            content: new TextEncoder().encode('hello'),
            contentType: 'text/plain',
            inline: false,
            contentId: '',
          },
          {
            filename: 'logo.png',
            content: new Uint8Array([1, 2, 3]),
            contentType: 'image/png',
            inline: true,
            contentId: 'logo',
          },
        ],
      }),
      baseConfig,
    );

    assert.deepEqual(result.attachments, [
      {
        filename: 'hello.txt',
        content: 'aGVsbG8=',
        content_type: 'text/plain',
      },
      {
        filename: 'logo.png',
        content: 'AQID',
        content_type: 'image/png',
        content_id: 'logo',
      },
    ]);
  });

  it('should preserve attachment content types with parameters', async () => {
    const result = await convertMessage(
      createBaseMessage({
        attachments: [
          {
            filename: 'invite.ics',
            content: new TextEncoder().encode('BEGIN:VCALENDAR'),
            contentType: 'text/calendar; charset=utf-8; method=REQUEST',
            inline: false,
            contentId: '',
          },
        ],
      }),
      baseConfig,
    );

    assert.equal(
      result.attachments?.[0]?.content_type,
      'text/calendar; charset=utf-8; method=REQUEST',
    );
  });

  // Left out: upstream's tests of base64 without Buffer or with Uint8Array#toBase64,
  // fallbacks for other runtimes; on Node, Buffer is always there (CLAUDE.md, Platform).
});

describe('generateIdempotencyKey', () => {
  it('should generate non-empty keys', () => {
    const key = generateIdempotencyKey();
    assert.match(key, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  });
});

const threadingConfig = createLettermintConfig({ apiToken: 'test-token' });

const headerOf = (headers, name) =>
  Object.entries(headers)
    .filter(([key]) => key.toLowerCase() === name.toLowerCase())
    .map(([, value]) => value);

describe('convertMessage() reply threading', () => {
  const base = {
    from: 'sender@example.com',
    to: 'recipient@example.com',
    subject: 'Re: Your request',
    content: { text: 'Thanks for getting in touch.' },
  };

  it('should write the typed threading fields', async () => {
    const message = createMessage({
      ...base,
      inReplyTo: '122@example.com',
      references: ['120@example.com', '121@example.com'],
    });
    const result = (await convertMessage(message, threadingConfig)).headers ?? {};

    assert.deepEqual(headerOf(result, 'In-Reply-To'), ['<122@example.com>']);
    assert.deepEqual(headerOf(result, 'References'), ['<120@example.com> <121@example.com>']);
  });

  it('should prefer a typed field over a custom header', async () => {
    const message = createMessage({
      ...base,
      inReplyTo: ['typed@example.com'],
      headers: { 'In-Reply-To': '<custom@example.com>' },
    });
    const result = (await convertMessage(message, threadingConfig)).headers ?? {};

    assert.deepEqual(headerOf(result, 'In-Reply-To'), ['<typed@example.com>']);
  });

  it('should let an empty list suppress a custom header', async () => {
    const message = createMessage({
      ...base,
      inReplyTo: [],
      references: [],
      headers: {
        'In-Reply-To': '<custom@example.com>',
        References: '<custom@example.com>',
      },
    });
    const result = (await convertMessage(message, threadingConfig)).headers ?? {};

    assert.deepEqual(headerOf(result, 'In-Reply-To'), []);
    assert.deepEqual(headerOf(result, 'References'), []);
  });

  it('should let a custom header through when the field is unset', async () => {
    const message = createMessage({
      ...base,
      headers: { 'In-Reply-To': '<custom@example.com>' },
    });
    const result = (await convertMessage(message, threadingConfig)).headers ?? {};

    assert.deepEqual(headerOf(result, 'In-Reply-To'), ['<custom@example.com>']);
  });
});

const CALENDAR_ICS =
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'METHOD:REQUEST',
    'BEGIN:VEVENT',
    'UID:1@example.com',
    'SUMMARY:Lunch',
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n') + '\r\n';

/** The invitation content as the providers below carry it: Base64. */
const CALENDAR_BASE64 = btoa(CALENDAR_ICS);

const AGENDA_ATTACHMENT = {
  inline: false,
  filename: 'agenda.txt',
  content: new TextEncoder().encode('agenda'),
  contentType: 'text/plain',
  contentId: '',
};

describe('convertMessage() calendar', () => {
  const invitation = (overrides = {}) =>
    createBaseMessage({
      calendar: { method: 'REQUEST', content: CALENDAR_ICS },
      ...overrides,
    });

  it('should carry the calendar as an invite.ics attachment', async () => {
    const result = await convertMessage(invitation(), baseConfig);

    assert.equal(result.attachments?.length, 1);
    assert.equal(result.attachments?.[0].filename, 'invite.ics');
    assert.equal(
      result.attachments?.[0].content_type,
      'text/calendar; charset=utf-8; method=REQUEST',
    );
    assert.equal(result.attachments?.[0].content, CALENDAR_BASE64);
    // An empty content ID keeps the part from being treated as inline.
    assert.equal(result.attachments?.[0].content_id, undefined);
  });

  it('should place the invitation ahead of the other attachments', async () => {
    const result = await convertMessage(
      invitation({ attachments: [AGENDA_ATTACHMENT] }),
      baseConfig,
    );

    assert.deepEqual(
      result.attachments?.map((attachment) => attachment.filename),
      ['invite.ics', 'agenda.txt'],
    );
  });

  it('should reject calendar content that never passed createMessage()', async () => {
    await assert.rejects(
      () =>
        convertMessage(
          createBaseMessage({
            calendar: { method: 'REQUEST', content: 'not a calendar' },
          }),
          baseConfig,
        ),
      { name: 'MailerTypeError', code: 'ALX_ERR_INVALID_MESSAGE' },
    );
  });
});
