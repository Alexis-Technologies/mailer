// Paths of the ported Lettermint transport (src/lettermint/) that upstream's
// suites leave out, against a stubbed fetch.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createMessage } = require('../../index.js');
const { LettermintTransport } = require('../../src/lettermint/index.js');

const message = (extra = {}) =>
  createMessage({
    from: 'alex@example.com',
    to: 'bob@example.com',
    subject: 'Hello',
    content: { text: 'Hi' },
    ...extra,
  });
const config = { apiToken: 'token', retries: 0 };
const hang = (url, init) =>
  new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason));
  });

describe('Lettermint', () => {
  it('should send custom headers, and fail a 200 without JSON', async (t) => {
    let headers;
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      headers = new Headers(init.headers);
      return new Response('<html>', { status: 200 });
    });
    const receipt = await new LettermintTransport({
      ...config,
      headers: { 'X-Custom': 'yes' },
    }).send(message());
    assert.strictEqual(headers.get('x-custom'), 'yes');
    assert.match(receipt.errorMessages[0], /^Invalid JSON response from Lettermint API: /);
  });

  it('should take its error or its errors from an error body', async (t) => {
    const cases = [
      [{ error: 'Route not found' }, 'Route not found'],
      [{ errors: { to: ['invalid'] } }, null],
      [{ errors: [{ field: 'to' }] }, '[{"field":"to"}]'],
    ];
    for (const [body, expected] of cases) {
      t.mock.restoreAll();
      t.mock.method(globalThis, 'fetch', async () => Response.json(body, { status: 422 }));
      const receipt = await new LettermintTransport(config).send(message());
      assert.strictEqual(receipt.successful, false);
      if (expected !== null) assert.deepStrictEqual(receipt.errorMessages, [expected]);
    }
  });

  it('should fail the send on the timeout, and stop a retry on an abort', async (t) => {
    t.mock.method(globalThis, 'fetch', hang);
    const slow = await new LettermintTransport({ ...config, timeout: 20 }).send(message());
    assert.strictEqual(slow.errors[0].category, 'timeout');

    t.mock.restoreAll();
    t.mock.method(globalThis, 'fetch', async () => new Response('', { status: 503 }));
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 30);
    await assert.rejects(
      new LettermintTransport({ ...config, retries: 1 }).send(message(), {
        signal: controller.signal,
      }),
      { name: 'AbortError' },
    );
  });

  it('should send nothing for a batch whose every message fails to convert', async (t) => {
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      return Response.json([]);
    });
    const broken = () => {
      throw new Error('Cannot read attachment');
    };
    const attachments = [
      {
        inline: false,
        filename: 'a.bin',
        content: broken,
        contentType: 'application/octet-stream',
        contentId: '',
      },
    ];
    const receipts = [];
    for await (const receipt of new LettermintTransport(config).sendMany([
      message({ attachments }),
    ])) {
      receipts.push(receipt);
    }
    assert.strictEqual(calls, 0);
    assert.deepStrictEqual(receipts[0].errorMessages, ['Cannot read attachment']);
  });

  it('should keep the caller reason of an abort during the wait between attempts', async (t) => {
    t.mock.method(globalThis, 'fetch', async () => new Response('busy', { status: 503 }));
    const controller = new AbortController();
    const reason = new Error('Stopped by the caller.');
    setTimeout(() => controller.abort(reason), 20);
    const transport = new LettermintTransport({ apiToken: 'token', retries: 3 });
    await assert.rejects(
      transport.send(message(), { signal: controller.signal }),
      (error) => error === reason,
    );
  });
});
