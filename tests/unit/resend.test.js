// Paths of the ported Resend transport (src/resend/) that upstream reaches
// only through its e2e suite, against a stubbed fetch.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createMessage } = require('../../index.js');
const { ResendTransport } = require('../../src/resend/index.js');
const PostalMime = require('postal-mime');
const { convertMessage } = require('../../src/resend/message-converter.js');

const message = (index = 0) =>
  createMessage({
    from: 'Alex "the Sender" <alex@example.com>',
    to: `bob${index}@example.com`,
    subject: 'Hello',
    content: { text: 'Hi' },
  });
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Resend', () => {
  it('should send custom headers and escape a quoted name', async (t) => {
    let request;
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      request = { headers: new Headers(init.headers), body: JSON.parse(init.body) };
      return json({ id: 'r1' });
    });
    const transport = new ResendTransport({ apiKey: 'key', headers: { 'X-Custom': 'yes' } });
    const receipt = await transport.send(message());
    assert.strictEqual(receipt.messageId, 'r1');
    assert.strictEqual(request.headers.get('x-custom'), 'yes');
    assert.strictEqual(request.body.from, '"Alex \\"the Sender\\"" <alex@example.com>');
  });

  it('should fail a 200 that is not JSON, and a request over the timeout', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response('<html>', { status: 200 }));
    const broken = await new ResendTransport({ apiKey: 'key', retries: 0 }).send(message());
    assert.strictEqual(broken.successful, false);
    assert.match(broken.errorMessages[0], /^Invalid JSON response from Resend API: /);

    t.mock.restoreAll();
    t.mock.method(
      globalThis,
      'fetch',
      (url, init) =>
        new Promise((resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason));
        }),
    );
    const slow = await new ResendTransport({ apiKey: 'key', retries: 0, timeout: 20 }).send(
      message(),
    );
    assert.deepStrictEqual(slow.errorMessages, ['Resend API request timed out after 20 ms.']);
  });

  it('should send more than 100 messages in batches of 100', async (t) => {
    const batches = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      const body = JSON.parse(init.body);
      batches.push(body.length);
      return json({ data: body.map((_, index) => ({ id: `b${batches.length}-${index}` })) });
    });
    const messages = async function* () {
      for (let index = 0; index < 150; index++) yield message(index);
    };
    const receipts = [];
    for await (const receipt of new ResendTransport({ apiKey: 'key' }).sendMany(messages())) {
      receipts.push(receipt);
    }
    assert.deepStrictEqual(batches, [100, 50]);
    assert.strictEqual(receipts.length, 150);
    assert.ok(receipts.every((receipt) => receipt.successful));
  });

  it('should fail each message of a failed batch', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => json({ message: 'Bad batch' }, 422));
    const receipts = [];
    const transport = new ResendTransport({ apiKey: 'key', retries: 0 });
    for await (const receipt of transport.sendMany([message(1), message(2)])) {
      receipts.push(receipt);
    }
    assert.deepStrictEqual(
      receipts.map((receipt) => receipt.errorMessages),
      [['Bad batch'], ['Bad batch']],
    );
  });

  it('should keep a display name with "<", "," or "@" a single mailbox', async () => {
    const name = 'x\\", eve@evil.example, "';
    const converted = await convertMessage(
      createMessage({
        from: { name: 'Support <attacker@evil.com>, Real', address: 'alex@example.com' },
        to: { name, address: 'bob@example.com' },
        subject: 'Hello',
        content: { text: 'Hi' },
      }),
      {},
    );
    const parsed = await PostalMime.parse(`From: ${converted.from}\r\nTo: ${converted.to}\r\n\r\n`);
    assert.deepStrictEqual(parsed.from, {
      address: 'alex@example.com',
      name: 'Support <attacker@evil.com>, Real',
    });
    assert.deepStrictEqual(parsed.to, [{ address: 'bob@example.com', name }]);
  });

  it('should end the send at once on an abort during the wait between attempts', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response('busy', { status: 503 }));
    const controller = new AbortController();
    const reason = new Error('Stopped by the caller.');
    setTimeout(() => controller.abort(reason), 20);
    const started = performance.now();
    await assert.rejects(
      new ResendTransport({ apiKey: 'key', retries: 3 }).send(message(), {
        signal: controller.signal,
      }),
      (error) => error === reason,
    );
    assert.ok(performance.now() - started < 500);
  });

  it('should make an idempotency key random, not derived from the clock and Math.random', (t) => {
    const { generateIdempotencyKey } = require('../../src/resend/message-converter.js');
    t.mock.method(Math, 'random', () => 0.5);
    t.mock.timers.enable({ apis: ['Date'], now: 0 });
    const first = generateIdempotencyKey();
    assert.notStrictEqual(first, generateIdempotencyKey());
    assert.match(first, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('should read a batch request at a time in sendMany, not its whole input first', async (t) => {
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      const body = JSON.parse(init.body);
      const data = [];
      for (let index = 0; index < body.length; index++) data.push({ id: `r${index}` });
      return json({ data });
    });
    let read = 0;
    const messages = (function* () {
      for (let index = 0; index < 1000; index++) {
        read++;
        yield message(index);
      }
    })();
    const transport = new ResendTransport({ apiKey: 're_key', retries: 0 });
    for await (const receipt of transport.sendMany(messages)) {
      assert.strictEqual(receipt.successful, true);
      break;
    }
    // The most a batch request takes.
    assert.strictEqual(read, 100);
  });
});
