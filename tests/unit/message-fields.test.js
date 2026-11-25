// Not ported: `scheduledAt`, `tracking` and `metadata` of a message (from
// unemail), checked by createMessage, and the refusal of a scheduled message by
// every transport that cannot schedule it, before anything is sent, as
// `unsupported`, which `./pool` fails over with.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createMessage } = require('../../index.js');
const { SmtpTransport } = require('../../src/smtp/index.js');
const { SesTransport } = require('../../src/ses/index.js');
const { SendGridTransport } = require('../../src/sendgrid/index.js');
const { MailgunTransport } = require('../../src/mailgun/index.js');
const { ResendTransport } = require('../../src/resend/index.js');
const { MailtrapTransport } = require('../../src/mailtrap/index.js');
const { MailerooTransport } = require('../../src/maileroo/index.js');
const { LettermintTransport } = require('../../src/lettermint/index.js');
const { PlunkTransport } = require('../../src/plunk/index.js');
const { JmapTransport } = require('../../src/jmap/index.js');
const { PoolTransport } = require('../../src/pool/index.js');
const { RetryTransport } = require('../../src/retry/index.js');
const { MockTransport } = require('../../src/mock/index.js');
const { MockSmtpServer } = require('../helpers/smtp/mock-smtp-server.js');

const base = {
  from: 'alex@example.com',
  to: 'bob@example.com',
  subject: 'Hello',
  content: { text: 'Hi' },
};
const tomorrow = new Date('2026-10-18T09:00:00Z');
const scheduled = () => createMessage({ ...base, scheduledAt: tomorrow });

describe('Fields', () => {
  it('should keep scheduledAt, tracking and metadata in createMessage, checked', () => {
    const message = createMessage({
      ...base,
      scheduledAt: tomorrow,
      tracking: { opens: false, clicks: true },
      metadata: { orderId: '42', 'tenant.id': 'acme', step_2: '' },
    });
    assert.deepStrictEqual(message.scheduledAt, tomorrow);
    assert.notStrictEqual(message.scheduledAt, tomorrow);
    assert.deepStrictEqual(message.tracking, { opens: false, clicks: true });
    assert.ok(Object.isFrozen(message.tracking));
    assert.deepStrictEqual(
      { ...message.metadata },
      { orderId: '42', 'tenant.id': 'acme', step_2: '' },
    );
    assert.strictEqual(Object.getPrototypeOf(message.metadata), null);
    assert.ok(Object.isFrozen(message.metadata));
    const plain = createMessage(base);
    assert.strictEqual(plain.scheduledAt, undefined);
    assert.strictEqual(plain.tracking, undefined);
    assert.strictEqual(plain.metadata, undefined);
    assert.deepStrictEqual(createMessage({ ...base, tracking: { opens: undefined } }).tracking, {});
  });

  it('should refuse an invalid scheduledAt, tracking or metadata', () => {
    const refused = [
      [{ scheduledAt: new Date('nope') }, /Invalid scheduledAt/],
      [{ scheduledAt: '2026-10-18T09:00:00Z' }, /Invalid scheduledAt/],
      [{ tracking: true }, /Invalid tracking: it must be an object/],
      [{ tracking: ['opens'] }, /Invalid tracking: it must be an object/],
      [{ tracking: { opened: true } }, /Invalid tracking field: opened/],
      [{ tracking: { opens: 'yes' } }, /Invalid tracking.opens/],
      [{ metadata: 'a=b' }, /Invalid metadata: it must be an object/],
      [{ metadata: { 'bad key': 'x' } }, /Invalid metadata key/],
      [{ metadata: { 'Bcc:\r\nx': 'x' } }, /Invalid metadata key/],
      [{ metadata: { ключ: 'x' } }, /Invalid metadata key/],
      [{ metadata: { ['k'.repeat(129)]: 'x' } }, /Invalid metadata key/],
      [{ metadata: { key: 'line\r\nbreak' } }, /Invalid metadata value of key/],
      [{ metadata: { key: 42 } }, /Invalid metadata value of key/],
    ];
    for (const [fields, error] of refused) {
      assert.throws(() => createMessage({ ...base, ...fields }), error, JSON.stringify(fields));
    }
  });

  it('should hold at most 64 keys in metadata, each value at most 1024 characters', () => {
    // Before: any number of keys of any length went into every request, and
    // into the header fields of the providers that write them as X-Metadata-*.
    const many = (count) => {
      const metadata = {};
      for (let i = 0; i < count; i++) metadata[`k${i}`] = 'v';
      return metadata;
    };
    assert.strictEqual(
      Object.keys(createMessage({ ...base, metadata: many(64) }).metadata).length,
      64,
    );
    assert.throws(() => createMessage({ ...base, metadata: many(65) }), /more than 64 keys/);
    const longest = createMessage({ ...base, metadata: { key: 'v'.repeat(1024) } });
    assert.strictEqual(longest.metadata.key.length, 1024);
    assert.throws(
      () => createMessage({ ...base, metadata: { key: 'v'.repeat(1025) } }),
      /Invalid metadata value of key: over 1024 characters/,
    );
  });

  const assertRefused = (receipt) => {
    assert.strictEqual(receipt.successful, false);
    assert.strictEqual(receipt.retryable, false);
    assert.strictEqual(receipt.errors[0].category, 'unsupported');
    assert.match(
      receipt.errorMessages[0],
      /Unsupported scheduledAt: \w+ cannot schedule a message/,
    );
  };

  it('should refuse a scheduled message in SMTP before it connects', async () => {
    const server = new MockSmtpServer();
    const port = await server.start();
    try {
      const transport = new SmtpTransport({ host: 'localhost', port, pool: false });
      assertRefused(await transport.send(scheduled()));
      const receipts = [];
      for await (const receipt of transport.sendMany([scheduled(), createMessage(base)])) {
        receipts.push(receipt);
      }
      assertRefused(receipts[0]);
      assert.strictEqual(receipts[1].successful, true);
      assert.strictEqual(server.getReceivedMessages().length, 1);
    } finally {
      await server.stop();
    }
  });

  const providers = {
    ses: () =>
      new SesTransport({
        authentication: { type: 'credentials', accessKeyId: 'AKID', secretAccessKey: 'secret' },
        retries: 0,
      }),
    mailtrap: () => new MailtrapTransport({ apiToken: 'token', retries: 0 }),
    lettermint: () => new LettermintTransport({ apiToken: 'token', retries: 0 }),
    plunk: () => new PlunkTransport({ apiKey: 'key', retries: 0 }),
  };

  for (const [name, make] of Object.entries(providers)) {
    it(`should refuse a scheduled message in ${name} without a request`, async (t) => {
      const fetch = t.mock.method(globalThis, 'fetch', async () => {
        throw new Error('no request expected');
      });
      const transport = make();
      assertRefused(await transport.send(scheduled()));
      const receipts = [];
      for await (const receipt of transport.sendMany([scheduled(), scheduled()])) {
        receipts.push(receipt);
      }
      assert.strictEqual(receipts.length, 2);
      for (const receipt of receipts) assertRefused(receipt);
      assert.strictEqual(fetch.mock.callCount(), 0);
    });
  }

  const INVITATION = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'METHOD:REQUEST',
    'BEGIN:VEVENT',
    'UID:1@example.com',
    'SUMMARY:Lunch',
    'END:VEVENT',
    'END:VCALENDAR',
    '',
  ].join('\r\n');

  it('should take what a provider cannot carry as unsupported: a second Lettermint tag, a sixth Plunk file', async (t) => {
    const fetch = t.mock.method(globalThis, 'fetch', async () => {
      throw new Error('no request expected');
    });
    const files = [];
    for (let i = 0; i < 5; i++) {
      const content = new Uint8Array(1);
      files.push({
        filename: `f${i}.txt`,
        contentType: 'text/plain',
        inline: false,
        contentId: '',
        content,
      });
    }
    const refusals = [
      [providers.lettermint(), { tags: ['a', 'b'] }, /at most one tag/],
      [
        providers.plunk(),
        { calendar: { method: 'REQUEST', content: INVITATION }, attachments: files },
        /at most five attachments/,
      ],
    ];
    for (const [transport, fields, error] of refusals) {
      const receipt = await transport.send(createMessage({ ...base, ...fields }));
      assert.match(receipt.errorMessages[0], error);
      assert.strictEqual(receipt.errors[0].category, 'unsupported');
      assert.strictEqual(receipt.retryable, false);
    }
    assert.strictEqual(fetch.mock.callCount(), 0);
  });

  it('should send a scheduled message to Resend alone, with scheduled_at', async (t) => {
    const bodies = [];
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      bodies.push({ url: String(input), body: JSON.parse(init.body) });
      return Response.json({ id: `r${bodies.length}` });
    });
    const transport = new ResendTransport({ apiKey: 'key', retries: 0 });
    const receipts = [];
    for await (const receipt of transport.sendMany([
      createMessage(base),
      scheduled(),
      createMessage(base),
    ])) {
      receipts.push(receipt);
    }
    // The batch API takes no scheduled message, so each of the chunk goes alone.
    assert.deepStrictEqual(
      receipts.map((receipt) => receipt.successful),
      [true, true, true],
    );
    assert.deepStrictEqual(
      bodies.map((body) => body.url),
      [
        'https://api.resend.com/emails',
        'https://api.resend.com/emails',
        'https://api.resend.com/emails',
      ],
    );
    assert.strictEqual(bodies[1].body.scheduled_at, scheduled().scheduledAt.toISOString());
    assert.strictEqual(bodies[0].body.scheduled_at, undefined);
  });

  it('should send metadata to Resend as tags, alone, and refuse what a tag cannot hold', async (t) => {
    const bodies = [];
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      bodies.push({ url: String(input), body: JSON.parse(init.body) });
      return Response.json({ id: `r${bodies.length}` });
    });
    const transport = new ResendTransport({ apiKey: 'key', retries: 0 });
    const receipts = [];
    for await (const receipt of transport.sendMany([
      createMessage({ ...base, tags: ['welcome'], metadata: { orderId: '42', tenant: 'acme-1' } }),
      createMessage({ ...base, metadata: { 'order.id': '42' } }),
      createMessage({ ...base, metadata: { note: 'two words' } }),
      createMessage({ ...base, tags: ['a'], metadata: { tag1: 'x' } }),
    ])) {
      receipts.push(receipt);
    }
    assert.deepStrictEqual(
      receipts.map((receipt) => receipt.successful),
      [true, false, false, false],
    );
    assert.strictEqual(bodies.length, 1);
    assert.strictEqual(bodies[0].url, 'https://api.resend.com/emails');
    assert.deepStrictEqual(bodies[0].body.tags, [
      { name: 'tag1', value: 'welcome' },
      { name: 'orderId', value: '42' },
      { name: 'tenant', value: 'acme-1' },
    ]);
    for (const receipt of receipts.slice(1)) {
      assert.match(receipt.errorMessages[0], /Resend takes metadata as tags/);
      assert.strictEqual(receipt.errors[0].category, 'unsupported');
      assert.strictEqual(receipt.retryable, false);
    }
  });

  it('should send send_at, the tracking of the message and custom_args to SendGrid', async (t) => {
    const bodies = [];
    t.mock.method(globalThis, 'fetch', async (_input, init) => {
      bodies.push(JSON.parse(init.body));
      return new Response(null, { status: 202, headers: { 'x-message-id': `sg${bodies.length}` } });
    });
    const now = () => Date.parse('2026-10-17T12:00:00Z');
    const transport = new SendGridTransport({ apiKey: 'SG.key', retries: 0, now });
    const sent = await transport.send(
      createMessage({
        ...base,
        scheduledAt: tomorrow,
        tracking: { opens: false },
        metadata: { orderId: '42' },
      }),
    );
    assert.strictEqual(sent.successful, true);
    assert.strictEqual(bodies[0].send_at, tomorrow.getTime() / 1000);
    assert.deepStrictEqual(bodies[0].custom_args, { orderId: '42' });
    assert.deepStrictEqual(bodies[0].tracking_settings.open_tracking, { enable: false });
    assert.deepStrictEqual(bodies[0].tracking_settings.click_tracking, {
      enable: true,
      enable_text: true,
    });
    await transport.send(createMessage({ ...base, tracking: { clicks: false } }));
    assert.deepStrictEqual(bodies[1].tracking_settings.click_tracking, {
      enable: false,
      enable_text: false,
    });
    assert.strictEqual(bodies[1].send_at, undefined);
    assert.strictEqual(bodies[1].custom_args, undefined);
    const late = await transport.send(
      createMessage({ ...base, scheduledAt: new Date(now() + 73 * 3600_000) }),
    );
    assert.match(late.errorMessages[0], /at most 72 hours ahead/);
    assert.strictEqual(late.errors[0].category, 'unsupported');
    assert.strictEqual(bodies.length, 2);
  });

  it('should send o:deliverytime, the tracking of the message and v: variables to Mailgun', async (t) => {
    const forms = [];
    t.mock.method(globalThis, 'fetch', async (_input, init) => {
      forms.push(init.body);
      return Response.json({ id: `<mg${forms.length}@mg.example.com>`, message: 'Queued' });
    });
    const transport = new MailgunTransport({
      apiKey: 'key',
      domain: 'mg.example.com',
      retries: 0,
      clickTracking: true,
    });
    const sent = await transport.send(
      createMessage({
        ...base,
        scheduledAt: tomorrow,
        tracking: { opens: false, clicks: false },
        metadata: { orderId: '42', tenant: 'acme' },
      }),
    );
    assert.strictEqual(sent.successful, true);
    const [form] = forms;
    assert.strictEqual(form.get('o:deliverytime'), 'Sun, 18 Oct 2026 09:00:00 GMT');
    assert.strictEqual(form.get('o:tracking-opens'), 'no');
    assert.strictEqual(form.get('o:tracking-clicks'), 'no');
    assert.strictEqual(form.get('v:orderId'), '42');
    assert.strictEqual(form.get('v:tenant'), 'acme');
    await transport.send(createMessage(base));
    assert.strictEqual(forms[1].get('o:tracking-clicks'), 'yes');
    assert.strictEqual(forms[1].get('o:tracking-opens'), 'yes');
    assert.strictEqual(forms[1].get('o:deliverytime'), null);
  });

  it('should send the metadata of the message to Mailtrap over that of the configuration', async (t) => {
    const bodies = [];
    t.mock.method(globalThis, 'fetch', async (_input, init) => {
      bodies.push(JSON.parse(init.body));
      return Response.json({ success: true, message_ids: [`mt${bodies.length}`] });
    });
    const transport = new MailtrapTransport({
      apiToken: 'token',
      retries: 0,
      metadata: { tenant: 'acme', stream: 'orders' },
    });
    const sent = await transport.send(
      createMessage({
        ...base,
        tags: ['first', 'second'],
        metadata: { tenant: 'globex', orderId: '42' },
      }),
    );
    assert.strictEqual(sent.successful, true);
    assert.deepStrictEqual(bodies[0].custom_variables, {
      tenant: 'globex',
      stream: 'orders',
      orderId: '42',
      tag_second: 'second',
    });
  });

  it('should send metadata to SES as tags, over the default ones, and refuse what a tag cannot hold', async (t) => {
    const bodies = [];
    t.mock.method(globalThis, 'fetch', async (_input, init) => {
      bodies.push(JSON.parse(init.body));
      return Response.json({ MessageId: `ses${bodies.length}` });
    });
    const transport = new SesTransport({
      authentication: { type: 'credentials', accessKeyId: 'AKID', secretAccessKey: 'secret' },
      retries: 0,
      defaultTags: { tenant: 'default', app: 'shop' },
    });
    const sent = await transport.send(
      createMessage({ ...base, tags: ['welcome'], metadata: { orderId: '42', tenant: 'acme' } }),
    );
    assert.strictEqual(sent.successful, true);
    assert.deepStrictEqual(bodies[0].Tags, [
      { Name: 'category', Value: 'welcome' },
      { Name: 'orderId', Value: '42' },
      { Name: 'tenant', Value: 'acme' },
      { Name: 'app', Value: 'shop' },
    ]);
    for (const metadata of [{ 'order.id': '1' }, { note: 'two words' }, { category: 'x' }]) {
      const refused = await transport.send(createMessage({ ...base, metadata }));
      assert.match(refused.errorMessages[0], /SES takes metadata as tags/);
      assert.strictEqual(refused.errors[0].category, 'unsupported');
    }
    assert.strictEqual(bodies.length, 1);
  });

  it('should send scheduled_at, one tracking switch and metadata as tags to Maileroo', async (t) => {
    const bodies = [];
    t.mock.method(globalThis, 'fetch', async (_input, init) => {
      bodies.push(JSON.parse(init.body));
      return Response.json({ success: true, data: { reference_id: `ref${bodies.length}` } });
    });
    const transport = new MailerooTransport({
      apiKey: 'key',
      retries: 0,
      tracking: true,
      tags: { app: 'shop', tenant: 'default' },
    });
    const sent = await transport.send(
      createMessage({
        ...base,
        tags: ['welcome'],
        scheduledAt: tomorrow,
        tracking: { clicks: false },
        metadata: { orderId: '42', tenant: 'acme' },
      }),
    );
    assert.strictEqual(sent.successful, true);
    assert.strictEqual(bodies[0].scheduled_at, '2026-10-18T09:00:00.000Z');
    assert.strictEqual(bodies[0].tracking, false);
    assert.deepStrictEqual(bodies[0].tags, {
      app: 'shop',
      tenant: 'acme',
      orderId: '42',
      tag1: 'welcome',
    });
    await transport.send(createMessage(base));
    assert.strictEqual(bodies[1].tracking, true);
    assert.strictEqual(bodies[1].scheduled_at, undefined);
    const refusals = [
      [{ tracking: { opens: true, clicks: false } }, /on or off together/],
      [{ metadata: { tag2: 'x' } }, /Maileroo takes metadata as tags/],
      [{ metadata: { note: 'x'.repeat(769) } }, /at most 768/],
    ];
    for (const [fields, error] of refusals) {
      const refused = await transport.send(createMessage({ ...base, ...fields }));
      assert.match(refused.errorMessages[0], error);
      assert.strictEqual(refused.errors[0].category, 'unsupported');
    }
    assert.strictEqual(bodies.length, 2);
  });

  it('should send the metadata and tracking of the message to Lettermint over its settings', async (t) => {
    const bodies = [];
    t.mock.method(globalThis, 'fetch', async (_input, init) => {
      bodies.push(JSON.parse(init.body));
      return Response.json(
        { message_id: `lm${bodies.length}`, status: 'pending' },
        { status: 202 },
      );
    });
    const transport = new LettermintTransport({
      apiToken: 'token',
      retries: 0,
      metadata: { tenant: 'default', app: 'shop' },
      settings: { trackOpens: true, trackClicks: true },
    });
    const sent = await transport.send(
      createMessage({
        ...base,
        tracking: { clicks: false },
        metadata: { tenant: 'acme', orderId: '42' },
      }),
    );
    assert.strictEqual(sent.successful, true);
    assert.deepStrictEqual(bodies[0].metadata, { tenant: 'acme', app: 'shop', orderId: '42' });
    assert.deepStrictEqual(bodies[0].settings, { track_opens: true, track_clicks: false });
    const plain = new LettermintTransport({ apiToken: 'token', retries: 0 });
    await plain.send(createMessage({ ...base, tracking: { opens: false } }));
    assert.deepStrictEqual(bodies[1].settings, { track_opens: false });
    assert.strictEqual(bodies[1].metadata, undefined);
    await plain.send(createMessage(base));
    assert.strictEqual(bodies[2].settings, undefined);
  });

  const CORE = 'urn:ietf:params:jmap:core';
  const MAIL = 'urn:ietf:params:jmap:mail';
  const SUBMISSION = 'urn:ietf:params:jmap:submission';

  it('should refuse a scheduled message in JMAP, and keep the order of a batch', async (t) => {
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      const url = String(input);
      if (url.endsWith('/.well-known/jmap')) {
        return Response.json({
          capabilities: { [CORE]: {}, [MAIL]: {}, [SUBMISSION]: {} },
          accounts: {
            a1: {
              name: 'A',
              isPersonal: true,
              isReadOnly: false,
              accountCapabilities: { [MAIL]: {}, [SUBMISSION]: {} },
            },
          },
          primaryAccounts: { [MAIL]: 'a1' },
          username: 'alex@example.com',
          apiUrl: 'https://jmap.example.com/api',
          downloadUrl: 'https://jmap.example.com/download/{accountId}/{blobId}/{name}',
          uploadUrl: 'https://jmap.example.com/upload/{accountId}/',
          eventSourceUrl: 'https://jmap.example.com/events',
          state: '1',
        });
      }
      const methodResponses = [];
      for (const [name, args, id] of JSON.parse(init.body).methodCalls) {
        calls.push(name);
        const created = {};
        for (const key in args.create ?? {}) created[key] = { id: key, blobId: 'b', threadId: 't' };
        const results = {
          'Mailbox/get': { list: [{ id: 'drafts', role: 'drafts', name: 'Drafts' }] },
          'Identity/get': { list: [{ id: 'i1', email: 'alex@example.com', name: 'Alex' }] },
          'Email/set': { created },
          'EmailSubmission/set': { created },
        };
        methodResponses.push([name, results[name], id]);
      }
      return Response.json({ methodResponses });
    });
    const transport = new JmapTransport({
      sessionUrl: 'https://jmap.example.com/.well-known/jmap',
      bearerToken: 'token',
      retries: 0,
    });
    assertRefused(await transport.send(scheduled()));
    assert.deepStrictEqual(calls, []);
    const receipts = [];
    const input = [createMessage(base), scheduled(), createMessage(base), createMessage(base)];
    for await (const receipt of transport.sendMany(input)) receipts.push(receipt);
    assert.deepStrictEqual(
      receipts.map((receipt) => receipt.successful),
      [true, false, true, true],
    );
    assertRefused(receipts[1]);
    // The runs on either side of the refused message go as two Email/set calls.
    assert.strictEqual(calls.filter((call) => call === 'Email/set').length, 2);
    const allRefused = [];
    for await (const receipt of transport.sendMany([scheduled(), scheduled()])) {
      allRefused.push(receipt);
    }
    assert.strictEqual(allRefused.length, 2);
    for (const receipt of allRefused) assertRefused(receipt);
  });

  it('should let the pool fail over with a refusal to a transport that schedules, and retry not retry it', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => {
      throw new Error('no request expected');
    });
    const mock = new MockTransport();
    const pool = new PoolTransport({
      strategy: 'priority',
      transports: [
        { transport: providers.ses(), priority: 2 },
        { transport: mock, priority: 1 },
      ],
    });
    // Changed: a refusal of scheduling was a validation failure, which stopped
    // failover, so the message was lost although another transport took it.
    assert.strictEqual((await pool.send(scheduled())).successful, true);
    assert.deepStrictEqual(mock.getSentMessages()[0].scheduledAt, tomorrow);
    const unable = new PoolTransport({
      strategy: 'priority',
      transports: [
        { transport: providers.ses(), priority: 2 },
        { transport: providers.plunk(), priority: 1 },
      ],
    });
    const refused = await unable.send(scheduled());
    assertRefused(refused);
    assert.deepStrictEqual(
      refused.errors.map((error) => [error.provider, error.category]),
      [
        ['ses', 'unsupported'],
        ['plunk', 'unsupported'],
      ],
    );
    let attempts = 0;
    const counted = {
      send: async (message, options) => {
        attempts++;
        return providers.ses().send(message, options);
      },
      async *sendMany() {},
    };
    const retry = new RetryTransport(counted, { maxAttempts: 3, initialDelay: 1 });
    assertRefused(await retry.send(scheduled()));
    assert.strictEqual(attempts, 1);
  });

  it('should record a scheduled message as it is in the mock transport', async () => {
    const mock = new MockTransport();
    const receipt = await mock.send(scheduled());
    assert.strictEqual(receipt.successful, true);
    assert.deepStrictEqual(mock.getSentMessages()[0].scheduledAt, tomorrow);
  });
});
