// Not ported: tests of the fetch fromUrl and Web Push make when the application passes none
// (internal/guarded-fetch.js): its lookup refuses what is not public, and what it answers is a
// Response as fetch's.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createGuardedFetch } = require('../../src/internal/guarded-fetch.js');

const listen = async (t, answer) => {
  const requests = [];
  const listener = http.createServer((request, response) => {
    requests.push({ method: request.method, url: request.url, headers: request.headers });
    answer(request, response);
  });
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => listener.close(() => resolve())));
  return { requests, port: listener.address().port };
};
const refused = () => Object.assign(new RangeError('not allowed'), { code: 'ALX_ERR_NOT_ALLOWED' });
const local = async () => [{ address: '127.0.0.1', family: 4 }];

describe('Guarded fetch', () => {
  it('should refuse in the lookup of its socket an address that is not public', async (t) => {
    const { requests, port } = await listen(t, (_request, response) => response.end('secret'));
    const fetch = createGuardedFetch({ lookup: local, refusal: refused });
    await assert.rejects(fetch(`http://files.example.com:${port}/a`), {
      code: 'ALX_ERR_NOT_ALLOWED',
    });
    // Any address of the answer that is not public refuses the name, and so does none.
    const mixed = async () => [
      { address: '93.184.215.14', family: 4 },
      { address: '::1', family: 6 },
    ];
    const none = async () => [];
    for (const lookup of [mixed, none]) {
      const guarded = createGuardedFetch({ lookup, refusal: refused });
      await assert.rejects(guarded(`http://files.example.com:${port}/a`), {
        code: 'ALX_ERR_NOT_ALLOWED',
      });
    }
    assert.strictEqual(requests.length, 0);
  });

  it('should answer a Response with the status, headers and body, and follow no redirect', async (t) => {
    const { requests, port } = await listen(t, (request, response) => {
      if (request.url === '/moved') {
        response.writeHead(302, { location: '/a' });
        return void response.end();
      }
      response.writeHead(200, { 'content-type': 'text/plain', 'x-one': 'a' });
      response.end('hello');
    });
    // The tests reach this machine by allowing every address.
    const fetch = createGuardedFetch({ lookup: local, refusal: refused, isAllowed: () => true });
    const response = await fetch(new URL(`http://files.example.com:${port}/a`), {
      headers: { authorization: 'Bearer t' },
    });
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.headers.get('content-type'), 'text/plain');
    assert.strictEqual(await response.text(), 'hello');
    assert.strictEqual(requests[0].headers.authorization, 'Bearer t');
    assert.strictEqual(requests[0].headers.host, `files.example.com:${port}`);
    const moved = await fetch(`http://files.example.com:${port}/moved`);
    assert.strictEqual(moved.status, 302);
    assert.strictEqual(moved.headers.get('location'), '/a');
    assert.strictEqual(await moved.text(), '');
    assert.strictEqual(requests.length, 2);
  });

  it('should reject with the reason of its signal', async (t) => {
    const { port } = await listen(t, () => {});
    const fetch = createGuardedFetch({ lookup: local, refusal: refused, isAllowed: () => true });
    const controller = new AbortController();
    const fetching = fetch(`http://files.example.com:${port}/a`, { signal: controller.signal });
    setTimeout(() => controller.abort(new Error('the caller gave up')), 20);
    await assert.rejects(fetching, /the caller gave up/);
  });
});
