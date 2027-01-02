// The private modules of src/internal/ that the subpaths share.
const { once } = require('node:events');
const net = require('node:net');
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { isUnsentRequestError } = require('../../src/internal/unsent.js');

const fetchFailed = (code) =>
  new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });

// The failure of fetch against a server that resets each connection once it
// has read something of it: the hello of TLS, or a whole request over http.
const resetOf = async (t, protocol) => {
  const server = net.createServer((socket) => {
    socket.on('error', () => {});
    socket.once('data', () => socket.resetAndDestroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `${protocol}://127.0.0.1:${server.address().port}/`;
  return fetch(url, { method: 'POST', body: '{}' }).then(
    () => assert.fail('the server answers nothing'),
    (error) => error,
  );
};

describe('Internal', () => {
  it('should hold that a request whose connection was never made was not sent', () => {
    const codes = ['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'CERT_HAS_EXPIRED'];
    for (const code of [...codes, 'UNABLE_TO_VERIFY_LEAF_SIGNATURE']) {
      assert.strictEqual(isUnsentRequestError(fetchFailed(code)), true, code);
    }
    const wrapped = new Error('JMAP request failed', { cause: fetchFailed('ECONNREFUSED') });
    assert.strictEqual(isUnsentRequestError(wrapped), true);
  });

  it('should hold that a reset, a timeout or a failure without a cause may have been sent', () => {
    for (const error of [
      fetchFailed('ECONNRESET'),
      new DOMException('The operation timed out.', 'TimeoutError'),
      new TypeError('fetch failed'),
      null,
    ]) {
      assert.strictEqual(isUnsentRequestError(error), false);
    }
  });

  it(
    'should hold that a reset in the TLS handshake came before the request, one after it may not',
    { skip: process.versions.bun || process.versions.deno ? 'the fetch of Node tells it' : false },
    async (t) => {
      // Before: both were an ECONNRESET, so a send that never left was of
      // unknown delivery and not retried (C95).
      assert.strictEqual(isUnsentRequestError(await resetOf(t, 'https')), true);
      assert.strictEqual(isUnsentRequestError(await resetOf(t, 'http')), false);
    },
  );

  it('should tell a bug by its type, code and cause, not by the words of its message', () => {
    const { isProgrammerError } = require('../../src/internal/programmer-error.js');
    const { MailerTypeError } = require('../../src/core/errors.js');
    const bun = Object.assign(new TypeError('Unable to connect'), { code: 'ConnectionRefused' });
    for (const failure of [
      fetchFailed('ECONNRESET'),
      bun,
      new MailerTypeError('The provider does not support it.', { code: 'ALX_ERR_UNSUPPORTED' }),
      new Error('this.config.connect is not a function'),
    ]) {
      assert.strictEqual(isProgrammerError(failure), false, failure.message);
    }
    for (const bug of [
      new TypeError('this.config.connect is not a function'),
      new TypeError("Cannot read properties of undefined (reading 'config')"),
      new RangeError('Invalid time value'),
      new ReferenceError('network is not defined'),
    ]) {
      assert.strictEqual(isProgrammerError(bug), true, bug.message);
    }
  });

  const { isDeliveryUnknown } = require('../../src/internal/delivery-unknown.js');
  const { checkRequestOptions, checkSecureUrl } = require('../../src/internal/config.js');
  const {
    exponentialDelayMs,
    isRetryableStatus,
    jitteredDelayMs,
    requestWithRetry,
  } = require('../../src/internal/http.js');

  class RejectedError extends Error {}

  // A request whose fetches answer in turn with `responses` (a Response, an
  // error to throw, or a function of the attempt's signal).
  const scripted = (responses, overrides = {}) => {
    const delays = [];
    let sends = 0;
    const request = {
      retries: 2,
      timeoutMs: 1000,
      // The retry mechanics, apart from the rules of an ambiguous failure.
      isIdempotent: true,
      send: async (signal) => {
        const next = responses[Math.min(sends++, responses.length - 1)];
        if (typeof next === 'function') return next(signal);
        if (next instanceof Error) throw next;
        return next;
      },
      read: async (response) => response.text(),
      reject: async (response) => new RejectedError(`HTTP ${response.status}`),
      isRetryable: (error) => !(error instanceof RejectedError),
      retryDelayMs: (attempt) => attempt + 1,
      createTimeoutError: () => new Error('Timed out.'),
      finalError: (error, attempts) => Object.assign(error, { attempts }),
      sleep: async (milliseconds) => {
        delays.push(milliseconds);
      },
      ...overrides,
    };
    return { request, delays, sends: () => sends };
  };

  it('should retry a retryable failure after its delay, then return the read result', async () => {
    const { request, delays, sends } = scripted([
      new TypeError('fetch failed'),
      new Response('ok'),
    ]);
    assert.strictEqual(await requestWithRetry(request), 'ok');
    assert.strictEqual(sends(), 2);
    assert.deepStrictEqual(delays, [1]);
  });

  it('should throw a failure that is not retryable at once, the last one with attempts', async () => {
    const rejected = scripted([new Response('no', { status: 400 })]);
    await assert.rejects(requestWithRetry(rejected.request), RejectedError);
    assert.strictEqual(rejected.sends(), 1);

    const spent = scripted([new TypeError('fetch failed')]);
    await assert.rejects(requestWithRetry(spent.request), { message: 'fetch failed', attempts: 3 });
    assert.deepStrictEqual(spent.delays, [1, 2]);
  });

  it('should not retry a failure after a 2xx, and make it of unknown delivery', async () => {
    const unreadable = () => {
      const response = new Response(null, { status: 200 });
      Object.defineProperty(response, 'text', { value: () => Promise.reject(new Error('reset')) });
      return response;
    };
    const { request, sends } = scripted([unreadable], { isIdempotent: false });
    const error = await requestWithRetry(request).catch((caught) => caught);
    assert.strictEqual(sends(), 1);
    assert.strictEqual(isDeliveryUnknown(error), true);

    const wrapped = scripted([unreadable], {
      isIdempotent: false,
      wrapAccepted: (cause) => new Error('wrapped', { cause }),
    });
    const wrapping = await requestWithRetry(wrapped.request).catch((caught) => caught);
    assert.strictEqual(wrapping.message, 'wrapped');
    assert.strictEqual(isDeliveryUnknown(wrapping), true);

    const refusal = new RejectedError('Refused in the body.');
    const answered = scripted([new Response('{}')], {
      isIdempotent: false,
      read: async () => {
        throw refusal;
      },
      isAnswer: (failure) => failure instanceof RejectedError,
    });
    const answer = await requestWithRetry(answered.request).catch((caught) => caught);
    assert.strictEqual(answer, refusal);
    assert.strictEqual(isDeliveryUnknown(answer), false);

    const idempotent = scripted([unreadable, new Response('ok')], { isIdempotent: true });
    assert.strictEqual(await requestWithRetry(idempotent.request), 'ok');
    assert.strictEqual(idempotent.sends(), 2);
  });

  it('should give the timeout error on an expired deadline, over the body too', async () => {
    const hang = (signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    const headers = scripted([hang], { timeoutMs: 5, retries: 0 });
    await assert.rejects(requestWithRetry(headers.request), { message: 'Timed out.' });

    const slowBody = (signal) => {
      const response = new Response(null, { status: 200 });
      Object.defineProperty(response, 'text', { value: () => hang(signal) });
      return response;
    };
    const body = scripted([slowBody], { timeoutMs: 5, retries: 0, isIdempotent: false });
    const error = await requestWithRetry(body.request).catch((caught) => caught);
    assert.strictEqual(error.message, 'Timed out.');
    assert.strictEqual(isDeliveryUnknown(error), true);

    const late = (signal) =>
      new Promise((resolve) => setTimeout(() => resolve(new Response(String(signal.aborted))), 5));
    const disabled = scripted([late], { timeoutMs: 0, isZeroTimeoutDisabled: true });
    assert.strictEqual(await requestWithRetry(disabled.request), 'false');
  });

  it('should end the retries with the reason of an abort of the caller', async () => {
    const controller = new AbortController();
    const reason = new Error('Stopped by the caller.');
    const { request } = scripted([new TypeError('fetch failed')], {
      signal: controller.signal,
      sleep: undefined,
      retryDelayMs: () => 60_000,
    });
    const pending = requestWithRetry(request);
    setTimeout(() => controller.abort(reason), 5);
    await assert.rejects(pending, (error) => error === reason);
  });

  it('should double delays from one second, and keep the jittered one in its upper half', () => {
    assert.deepStrictEqual([0, 1, 2, 3].map(exponentialDelayMs), [1000, 2000, 4000, 8000]);
    for (let attempt = 0; attempt < 8; attempt++) {
      const baseMs = Math.min(1000 * 2 ** attempt, 10_000);
      const delayMs = jitteredDelayMs(attempt);
      assert.ok(delayMs >= baseMs / 2 && delayMs <= baseMs, String(delayMs));
    }
  });

  it('should take a timeout as a number of milliseconds or none, retries as a whole number', () => {
    for (const timeoutMs of [0, 1, 30_000, Infinity]) checkRequestOptions(timeoutMs, 0);
    for (const timeoutMs of [-1, Number.NaN, '30000', undefined]) {
      assert.throws(() => checkRequestOptions(timeoutMs, 3), {
        name: 'MailerRangeError',
        code: 'ALX_ERR_INVALID_CONFIG',
      });
    }
    for (const retries of [-1, 1.5, Infinity, '3']) {
      assert.throws(() => checkRequestOptions(30_000, retries), {
        name: 'MailerRangeError',
        code: 'ALX_ERR_INVALID_CONFIG',
      });
    }
  });

  it('should wait for a Retry-After, and not when it is longer than half a minute', async () => {
    const busy = (retryAfterMilliseconds) =>
      Object.assign(new Error('Busy'), { retryAfterMilliseconds });
    const soon = scripted([busy(1500), new Response('ok')]);
    assert.strictEqual(await requestWithRetry(soon.request), 'ok');
    assert.deepStrictEqual(soon.delays, [1500]);

    const later = scripted([busy(60_000), new Response('ok')]);
    await assert.rejects(requestWithRetry(later.request), { message: 'Busy', attempts: 1 });
    assert.strictEqual(later.sends(), 1);
    assert.deepStrictEqual(later.delays, []);
  });

  it('should retry a timeout, a rate limit and a server error by default', async () => {
    assert.deepStrictEqual([400, 401, 404, 408, 422, 429, 500, 503, 301].map(isRetryableStatus), [
      false,
      false,
      false,
      true,
      false,
      true,
      true,
      true,
      false,
    ]);
    const reject = async (response) =>
      Object.assign(new Error('HTTP'), { statusCode: response.status });
    const limited = scripted([new Response('', { status: 429 }), new Response('ok')], {
      reject,
      isRetryable: undefined,
      retryDelayMs: undefined,
    });
    assert.strictEqual(await requestWithRetry(limited.request), 'ok');
    assert.ok(limited.delays[0] >= 500 && limited.delays[0] <= 1000, String(limited.delays[0]));
    const refused = scripted([new Response('', { status: 400 })], {
      reject,
      isRetryable: undefined,
    });
    await assert.rejects(requestWithRetry(refused.request), { statusCode: 400 });
    assert.strictEqual(refused.sends(), 1);
  });

  it('should take a provider URL as HTTPS, or plain HTTP only to a loopback host', () => {
    const allowed = [
      'https://api.example.com/v1',
      'http://localhost:8080',
      'http://mail.localhost/',
      'http://127.0.0.1:3000',
      'http://127.1/',
      'http://[::1]:8080/',
    ];
    for (const url of allowed) checkSecureUrl(url, 'baseUrl');
    for (const url of ['http://api.example.com', 'http://10.0.0.1/', 'ftp://a.example', 'nope']) {
      assert.throws(
        () => checkSecureUrl(url, 'baseUrl'),
        { name: 'MailerTypeError', code: 'ALX_ERR_INVALID_CONFIG' },
        url,
      );
    }
  });

  it('should refuse a URL that carries a user or a password, never showing it', () => {
    // Before (C6): fetch refused it at the first send with an error that
    // printed the URL whole (a bot token in the path of Telegram, the secret of
    // a webhook), which became the receipt's text, of unknown delivery.
    const { checkWebhookUrl } = require('../../src/internal/channel/webhook-url.js');
    const { createChannelMessage } = require('../../src/channels/index.js');
    for (const url of [
      'https://proxy:SecretPw@bot.example.com',
      'https://user@hooks.example.com/x',
    ]) {
      assert.throws(
        () => checkSecureUrl(url, 'baseUrl'),
        (error) => /no user or password/.test(error.message) && !error.message.includes('SecretPw'),
      );
      assert.throws(
        () => checkWebhookUrl(url, 'webhookUrl'),
        (error) => /no user or password/.test(error.message) && !error.message.includes('SecretPw'),
      );
      assert.throws(
        () =>
          createChannelMessage({
            channel: 'teams',
            to: { serviceUrl: url, conversationId: '19:a' },
            text: 'x',
          }),
        /with no user/,
      );
    }
  });

  const { readJson, readText } = require('../../src/internal/body.js');

  // A body of `chunks` chunks of `size` bytes, counting how many were pulled.
  const counted = (chunks, size) => {
    let pulled = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (pulled === chunks) {
          controller.close();
          return;
        }
        pulled++;
        controller.enqueue(new Uint8Array(size).fill(0x61));
      },
    });
    return { stream, pulled: () => pulled };
  };

  it('should read a body within its bound, as text or JSON', async () => {
    const split = new TextEncoder().encode('{"name":"Дуже"}');
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(split.subarray(0, 11));
        controller.enqueue(split.subarray(11));
        controller.close();
      },
    });
    assert.deepStrictEqual(await readJson(new Response(body)), { name: 'Дуже' });
    assert.strictEqual(await readText(new Response(null)), '');

    const long = counted(100, 1024);
    await assert.rejects(readText(new Response(long.stream), 10 * 1024), {
      name: 'MailerRangeError',
      code: 'ALX_ERR_LIMIT_EXCEEDED',
    });
    assert.ok(long.pulled() < 20, String(long.pulled()));

    const declared = new Response('small', { headers: { 'Content-Length': '999999999' } });
    await assert.rejects(readText(declared), {
      name: 'MailerRangeError',
      code: 'ALX_ERR_LIMIT_EXCEEDED',
    });
  });

  it('should not retry an ambiguous failure of a send, unless it has a key', async () => {
    const refused = new TypeError('fetch failed', {
      cause: Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }),
    });
    const reset = new TypeError('fetch failed', {
      cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
    });
    const reject = async (response) =>
      Object.assign(new Error('HTTP'), { statusCode: response.status });
    const plain = { isIdempotent: false, reject };

    const lost = scripted([reset, new Response('ok')], plain);
    const lostError = await requestWithRetry(lost.request).catch((caught) => caught);
    assert.strictEqual(lost.sends(), 1);
    assert.strictEqual(isDeliveryUnknown(lostError), true);

    const gateway = scripted([new Response('', { status: 504 }), new Response('ok')], plain);
    const gatewayError = await requestWithRetry(gateway.request).catch((caught) => caught);
    assert.strictEqual(gateway.sends(), 1);
    assert.strictEqual(isDeliveryUnknown(gatewayError), true);

    const never = scripted([refused, new Response('ok')], plain);
    assert.strictEqual(await requestWithRetry(never.request), 'ok');
    assert.strictEqual(never.sends(), 2);

    const keyed = scripted([reset, new Response('', { status: 503 })], {
      ...plain,
      hasIdempotencyKey: true,
      retries: 1,
    });
    const keyedError = await requestWithRetry(keyed.request).catch((caught) => caught);
    assert.strictEqual(keyed.sends(), 2);
    assert.strictEqual(isDeliveryUnknown(keyedError), true);

    const read = scripted([reset, new Response('', { status: 503 })], { reject, retries: 1 });
    const readError = await requestWithRetry(read.request).catch((caught) => caught);
    assert.strictEqual(read.sends(), 2);
    assert.strictEqual(isDeliveryUnknown(readError), false);
  });

  it('should make a status the provider holds ambiguous of unknown delivery, as a 504', async () => {
    const reject = async (response) =>
      Object.assign(new Error('HTTP'), { statusCode: response.status });
    // A 5xx of Telegram may come once the message went: not sent again.
    const held = scripted([new Response('', { status: 502 }), new Response('ok')], {
      isIdempotent: false,
      isRetryable: () => true,
      reject,
      isAmbiguousStatus: (status) => status >= 500,
    });
    const error = await requestWithRetry(held.request).catch((caught) => caught);
    assert.strictEqual(held.sends(), 1);
    assert.strictEqual(isDeliveryUnknown(error), true);
    assert.strictEqual(error.statusCode, 502);
    // Before: without it, a 502 was retried as a server error, and sent twice.
    const plain = scripted([new Response('', { status: 502 }), new Response('ok')], {
      isIdempotent: false,
      isRetryable: () => true,
      reject,
    });
    assert.strictEqual(await requestWithRetry(plain.request), 'ok');
    assert.strictEqual(plain.sends(), 2);
  });

  it('should tell onRetry of each retry, with its attempt, wait and error, before the wait', async () => {
    const events = [];
    const failure = new TypeError('fetch failed');
    const busy = Object.assign(new Error('Busy'), { retryAfterMilliseconds: 1500 });
    const { request, delays } = scripted([failure, busy, new Response('ok')], {
      onRetry: (event) => events.push({ ...event, waitedBefore: delays.length }),
    });
    assert.strictEqual(await requestWithRetry(request), 'ok');
    assert.deepStrictEqual(events, [
      { attempt: 1, delayMilliseconds: 1, error: failure, waitedBefore: 0 },
      { attempt: 2, delayMilliseconds: 1500, error: busy, waitedBefore: 1 },
    ]);
    assert.deepStrictEqual(delays, [1, 1500]);
  });

  it('should serve SMTP, OAuth 2.0 and the HTTP providers with one loopback rule', () => {
    const { isLoopbackAddress, isLoopbackHost } = require('../../src/internal/loopback.js');
    const { OAuth2TokenManager } = require('../../src/smtp/oauth2.js');
    const loopback = [
      'localhost',
      'LOCALHOST.',
      'mail.localhost',
      '127.0.0.1',
      '127.12.0.3',
      '::1',
      '[::1]',
      '::ffff:127.0.0.1',
      '0:0:0:0:0:0:0:1',
      '::1%lo0',
    ];
    for (const host of loopback) assert.strictEqual(isLoopbackHost(host), true, host);
    for (const host of [
      'example.com',
      'localhost.example.com',
      '10.0.0.1',
      '::2',
      '::ffff:10.0.0.1',
      '127.1',
    ]) {
      assert.strictEqual(isLoopbackHost(host), false, host);
    }
    assert.strictEqual(isLoopbackAddress('localhost'), false);

    // The token endpoint of OAuth 2.0 used to allow only four spellings.
    const refresh = (tokenEndpoint) => ({
      type: 'oauth2',
      user: 'u',
      clientId: 'id',
      clientSecret: 'secret',
      refreshToken: 'refresh',
      tokenEndpoint,
    });
    for (const endpoint of [
      'http://127.0.0.2/token',
      'http://auth.localhost/token',
      'http://[::ffff:7f00:1]/',
    ]) {
      assert.doesNotThrow(() => new OAuth2TokenManager(refresh(endpoint)), endpoint);
    }
    assert.throws(
      () => new OAuth2TokenManager(refresh('http://auth.example.com/token')),
      TypeError,
    );
  });

  it('should bind the component of a log, build records lazily, and never throw', (t) => {
    const { createLog, warnDegradation } = require('../../src/internal/log.js');
    const records = [];
    const pinoLike = (bindings = {}) => ({
      child: (more) => pinoLike({ ...bindings, ...more }),
      isLevelEnabled: (level) => level !== 'trace',
      debug: (properties, message) =>
        records.push(['debug', { ...bindings, ...properties }, message]),
      trace: () => assert.fail('trace is not enabled'),
      warn: (properties, message) =>
        records.push(['warn', { ...bindings, ...properties }, message]),
    });
    const log = createLog(pinoLike(), { transport: 'smtp' });
    log.write('debug', { step: 'connect' }, 'Connected.');
    log.write('trace', () => assert.fail('built for a level not written'), 'Never.');
    log.write('info', { step: 'none' }, 'No info method.');
    // A logger without child() gets the bindings in each record.
    const plain = [];
    createLog({ debug: (properties) => plain.push(properties) }, { transport: 'ses' }).write(
      'debug',
      { attempt: 1 },
      'Retrying.',
    );
    assert.deepStrictEqual(records, [
      ['debug', { transport: 'smtp', step: 'connect' }, 'Connected.'],
    ]);
    assert.deepStrictEqual(plain, [{ transport: 'ses', attempt: 1 }]);

    const warnings = t.mock.method(process, 'emitWarning', () => {});
    createLog(
      {
        debug: () => {
          throw new Error('Sink down');
        },
      },
      {},
    ).write('debug', {}, 'x');
    assert.strictEqual(warnings.mock.calls[0].arguments[1].code, 'MAILER_LOGGER_FAILED');

    // A degradation goes to the logger, or to console.warn without one.
    warnDegradation(log, 'MAILER_SMTP_PLAINTEXT', 'Sent without TLS.', { host: 'mx' });
    assert.deepStrictEqual(records.at(-1), [
      'warn',
      { transport: 'smtp', code: 'MAILER_SMTP_PLAINTEXT', host: 'mx' },
      'Sent without TLS.',
    ]);
    const consoleWarn = t.mock.method(console, 'warn', () => {});
    warnDegradation(createLog(undefined, {}), 'MAILER_DKIM_UNSIGNED', 'Sent unsigned.');
    assert.deepStrictEqual(consoleWarn.mock.calls[0].arguments, [
      'MAILER_DKIM_UNSIGNED: Sent unsigned.',
    ]);
    createLog(undefined, {}).write('warn', () => assert.fail('no logger'), 'x');
    assert.strictEqual(createLog(undefined, {}).isEnabled('warn'), false);
  });

  it('should keep the order in sendConcurrently and at most `limit` sends at once', async () => {
    const { sendConcurrently } = require('../../src/internal/batch.js');
    let read = 0;
    let inFlight = 0;
    let most = 0;
    const messages = (function* () {
      for (let index = 0; index < 6; index++) {
        read++;
        yield index;
      }
    })();
    // Later messages finish sooner, so the receipts come back out of order.
    const send = async (index) => {
      inFlight++;
      most = Math.max(most, inFlight);
      await new Promise((resolve) => setTimeout(resolve, (6 - index) * 2));
      inFlight--;
      return index;
    };
    const receipts = [];
    for await (const receipt of sendConcurrently(messages, 3, send)) {
      receipts.push(receipt);
      if (receipts.length === 1) assert.ok(read <= 3, `read ${read} before the first receipt`);
    }
    assert.deepStrictEqual(receipts, [0, 1, 2, 3, 4, 5]);
    assert.strictEqual(most, 3);
  });

  it('should read after each receipt in sendConcurrently with a limit of 1', async () => {
    const { sendConcurrently } = require('../../src/internal/batch.js');
    const events = [];
    const messages = (async function* () {
      for (let index = 0; index < 3; index++) {
        events.push(`read ${index}`);
        yield index;
      }
    })();
    for await (const receipt of sendConcurrently(messages, 1, async (index) => index)) {
      events.push(`receipt ${receipt}`);
    }
    assert.deepStrictEqual(events, [
      'read 0',
      'receipt 0',
      'read 1',
      'receipt 1',
      'read 2',
      'receipt 2',
    ]);
  });

  it('should close its input early in sendConcurrently and surface failures in turn', async (t) => {
    const { sendConcurrently } = require('../../src/internal/batch.js');
    let closed = false;
    const messages = (function* () {
      try {
        for (let index = 0; ; index++) yield index;
      } finally {
        closed = true;
      }
    })();
    for await (const receipt of sendConcurrently(messages, 2, async (index) => index)) {
      assert.strictEqual(receipt, 0);
      break;
    }
    assert.ok(closed);

    // A later send that fails while an earlier one is awaited is no unhandled
    // rejection; its error comes when its turn does.
    const unhandled = [];
    const onUnhandled = (reason) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    t.after(() => process.off('unhandledRejection', onUnhandled));
    const send = async (index) => {
      if (index === 1) throw new Error('second failed');
      await new Promise((resolve) => setTimeout(resolve, 10));
      return index;
    };
    const receipts = [];
    await assert.rejects(async () => {
      for await (const receipt of sendConcurrently([0, 1, 2], 3, send)) receipts.push(receipt);
    }, /second failed/);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepStrictEqual(receipts, [0]);
    assert.deepStrictEqual(unhandled, []);

    const aborted = AbortSignal.abort(new Error('stop'));
    await assert.rejects(async () => {
      for await (const receipt of sendConcurrently([0], 1, async (index) => index, aborted)) {
        assert.fail(receipt);
      }
    }, /stop/);
  });

  it('should require concurrency to be a positive integer', () => {
    const { checkConcurrency } = require('../../src/internal/config.js');
    for (const concurrency of [1, 8]) checkConcurrency(concurrency);
    for (const concurrency of [0, -1, 1.5, Infinity, '2', undefined]) {
      assert.throws(
        () => checkConcurrency(concurrency),
        { name: 'MailerRangeError', code: 'ALX_ERR_INVALID_CONFIG' },
        String(concurrency),
      );
    }
  });

  it('should make every provider that took validateSsl refuse false', () => {
    const transports = [
      [
        require('../../src/ses/index.js').SesTransport,
        { authentication: { type: 'credentials', accessKeyId: 'A', secretAccessKey: 'S' } },
      ],
      [require('../../src/resend/index.js').ResendTransport, { apiKey: 're_key' }],
      [require('../../src/sendgrid/index.js').SendGridTransport, { apiKey: 'SG.key' }],
      [
        require('../../src/mailgun/index.js').MailgunTransport,
        { apiKey: 'key', domain: 'mg.example.com' },
      ],
      [require('../../src/mailtrap/index.js').MailtrapTransport, { token: 'token' }],
      [require('../../src/plunk/index.js').PlunkTransport, { apiKey: 'sk_key' }],
    ];
    for (const [Transport, config] of transports) {
      assert.throws(() => new Transport({ ...config, validateSsl: false }), /fetch checks every/);
      assert.ok(new Transport({ ...config, validateSsl: true }));
      assert.ok(new Transport(config));
    }
  });
});

describe('Config', () => {
  it('should refuse a clock that is not a function where a provider takes one', () => {
    // Before: azure, sendgrid, mailersend and smtp2go took any `now`, and
    // failed at the first send that read it.
    const { AzureTransport } = require('../../src/azure/index.js');
    const { MailerSendTransport } = require('../../src/mailersend/index.js');
    const { SendGridTransport } = require('../../src/sendgrid/index.js');
    const { Smtp2goTransport } = require('../../src/smtp2go/index.js');
    const key = Buffer.from('k').toString('base64');
    const makers = [
      () =>
        new AzureTransport({
          endpoint: 'https://a.communication.azure.com',
          accessKey: key,
          now: 1,
        }),
      () => new MailerSendTransport({ apiKey: 'k', now: 1 }),
      () => new SendGridTransport({ apiKey: 'k', now: 1 }),
      () => new Smtp2goTransport({ apiKey: 'k', now: 1 }),
    ];
    for (const make of makers) assert.throws(make, /now must be a function/);
  });
});

describe('Decorators', () => {
  it('should let pool and retry keep their loops to themselves', () => {
    const { PoolTransport } = require('../../src/pool/index.js');
    const { RetryTransport } = require('../../src/retry/index.js');
    const inner = { id: 'x', send: async () => ({ successful: true, messageId: 'm' }) };
    assert.strictEqual(
      'deliver' in new PoolTransport({ strategy: 'priority', transports: [{ transport: inner }] }),
      false,
    );
    assert.strictEqual('withRetries' in new RetryTransport(inner), false);
  });
});

describe('Internal', () => {
  it('should take a timeout past what a timer keeps as a long one, not one of 1 ms', async (t) => {
    // Before: a timeout over 2^31 - 1 ms went to setTimeout as it was, which
    // fires such a delay at once, so every request of a provider with
    // timeout: 3e9 timed out, and AbortSignal.timeout past 2^32 - 1 threw.
    const { timerMs } = require('../../src/internal/sleep.js');
    assert.strictEqual(timerMs(1000), 1000);
    assert.strictEqual(timerMs(0), 0);
    assert.strictEqual(timerMs(3e9), 2_147_483_647);
    assert.strictEqual(timerMs(Number.POSITIVE_INFINITY), 2_147_483_647);
    const { createMessage } = require('../../index.js');
    const { PostmarkTransport } = require('../../src/postmark/index.js');
    t.mock.method(globalThis, 'fetch', async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return Response.json({ MessageID: 'pm-1', ErrorCode: 0 });
    });
    const postmark = new PostmarkTransport({ serverToken: 'token', timeout: 3e9, retries: 0 });
    const receipt = await postmark.send(
      createMessage({
        from: 'a@example.com',
        to: 'b@example.com',
        subject: 's',
        content: { text: 'x' },
      }),
    );
    assert.strictEqual(receipt.successful, true, receipt.errorMessages?.join());
    const { TeeTransport } = require('../../src/tee/index.js');
    const { fakeTransport, sent } = require('../helpers/decorators/fake.js');
    const outcomes = [];
    const tee = new TeeTransport(fakeTransport(), {
      mirrors: [fakeTransport(async () => sent('m'))],
      timeout: 5e9,
      awaitMirrors: true,
      onMirror: (outcome) => outcomes.push(outcome.receipt?.successful ?? outcome.error?.message),
    });
    await tee.send(
      createMessage({
        from: 'a@example.com',
        to: 'b@example.com',
        subject: 's',
        content: { text: 'x' },
      }),
    );
    assert.deepStrictEqual(outcomes, [true]);
  });

  it('should tell of a logger that throws once, by its name, not its text', (t) => {
    // Before: every record a broken logger threw on was a process warning, with
    // its error text as it was, such as the recipient it failed to write.
    const { createLog } = require('../../src/internal/log.js');
    const warnings = [];
    t.mock.method(process, 'emitWarning', (text, options) => warnings.push([options.code, text]));
    const log = createLog(
      {
        info: () => {
          throw new Error('cannot write bob@example.com');
        },
      },
      {},
    );
    for (let i = 0; i < 25; i++) log.write('info', {}, 'x');
    assert.strictEqual(warnings.length, 1);
    assert.strictEqual(warnings[0][0], 'MAILER_LOGGER_FAILED');
    assert.match(warnings[0][1], /threw Error; its later failures are not told/);
    assert.doesNotMatch(warnings[0][1], /bob@example\.com/);
  });

  it('should describe a thrown value that cannot be printed rather than throw', () => {
    const { describeThrown } = require('../../src/internal/callback.js');
    const unprintable = {
      toString() {
        throw new Error('no text');
      },
    };
    for (const value of [Object.create(null), unprintable]) {
      assert.strictEqual(describeThrown(value), 'a value that cannot be printed');
    }
    assert.strictEqual(describeThrown(Symbol('x')), 'Symbol(x)');
    assert.strictEqual(describeThrown(new Error('mail bob@example.com')), 'mail [REDACTED]');
  });

  it('should keep the work of a logger whose child() or isLevelEnabled() throws', (t) => {
    const { createLog } = require('../../src/internal/log.js');
    const warnings = [];
    t.mock.method(process, 'emitWarning', (text, options) => warnings.push(options.code));
    const records = [];
    const throwingChild = {
      child: () => {
        throw new Error('no child');
      },
      warn: (properties) => records.push(properties),
    };
    const log = createLog(throwingChild, { transport: 'smtp' });
    log.write('warn', { step: 'connect' }, 'Slow.');
    assert.deepStrictEqual(records, [{ transport: 'smtp', step: 'connect' }]);

    const throwingLevel = {
      isLevelEnabled: () => {
        throw new Error('no levels');
      },
      warn: () => assert.fail('not written while its level cannot be read'),
    };
    const quiet = createLog(throwingLevel, {});
    quiet.write('warn', {}, 'Never.');
    assert.strictEqual(quiet.isEnabled('warn'), false);
    assert.deepStrictEqual(warnings, ['MAILER_LOGGER_FAILED', 'MAILER_LOGGER_FAILED']);
  });

  it('should write nothing with logger: false, not even the warnings of no logger', (t) => {
    const { createLog, warnDegradation } = require('../../src/internal/log.js');
    const { warnProcess, warnThrown } = require('../../src/internal/callback.js');
    const warnings = t.mock.method(process, 'emitWarning', () => {});
    const consoleWarn = t.mock.method(console, 'warn', () => {});
    const quiet = createLog(false, { transport: 'smtp' });
    assert.equal(quiet.hasLogger, false);
    assert.equal(quiet.quiet, true);
    assert.equal(quiet.isEnabled('warn'), false);
    quiet.write('warn', {}, 'x');
    warnDegradation(quiet, 'MAILER_SMTP_PLAINTEXT', 'Sent without TLS.');
    warnProcess(quiet, 'MAILER_RATELIMIT_EVICTED', 'Dropped.');
    warnThrown(quiet, 'The onMirror of TeeTransport', new Error('broke'), 'MAILER_TEE_FAILED');
    assert.equal(warnings.mock.callCount(), 0);
    assert.equal(consoleWarn.mock.callCount(), 0);
    // Without a logger, a warning of its own kind, as before.
    warnProcess(createLog(undefined, {}), 'MAILER_RATELIMIT_EVICTED', 'Dropped.');
    assert.equal(warnings.mock.calls[0].arguments[1].code, 'MAILER_RATELIMIT_EVICTED');
  });

  it('should tell a callback that threw to the logger when there is one, as a process warning when none', (t) => {
    const { createLog } = require('../../src/internal/log.js');
    const { warnThrown } = require('../../src/internal/callback.js');
    const warnings = [];
    t.mock.method(process, 'emitWarning', (text, options) => warnings.push([options.code, text]));
    const records = [];
    const logger = { warn: (properties, message) => records.push([properties, message]) };
    const error = new Error('cannot write to bob@example.com');
    warnThrown(
      createLog(logger, { decorator: 'hooks' }),
      'The afterSend hook',
      error,
      'MAILER_HOOK_FAILED',
    );
    assert.deepEqual(records, [
      [
        { decorator: 'hooks', code: 'MAILER_HOOK_FAILED' },
        'The afterSend hook threw: cannot write to [REDACTED]',
      ],
    ]);
    assert.deepEqual(warnings, []);
    warnThrown(createLog(undefined, {}), 'The afterSend hook', error, 'MAILER_HOOK_FAILED');
    assert.deepEqual(warnings, [
      ['MAILER_HOOK_FAILED', 'The afterSend hook threw: cannot write to [REDACTED]'],
    ]);
  });
});

describe('Receipts', () => {
  it('should name its category, or its status, in every failed receipt the library makes', () => {
    // Before: receipts of the library's own conditions (an answer without an
    // id, a repeat, a failure of the decorators) had none, and were classified
    // by the words of their text, which can hold the caller's data: the key
    // `order-timeout-1` made a receipt of ./idempotency a timeout.
    const fs = require('node:fs');
    const path = require('node:path');
    const root = path.join(__dirname, '../../src');
    const files = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name.endsWith('.js')) files.push(full);
      }
    };
    walk(root);
    const unnamed = [];
    for (const file of files) {
      if (file.endsWith(path.join('core', 'receipt.js'))) continue;
      const text = fs.readFileSync(file, 'utf8');
      let at = text.indexOf('createFailedReceipt(');
      while (at !== -1) {
        // The text of the call, to its closing parenthesis.
        let depth = 0;
        let end = at + 'createFailedReceipt'.length;
        for (; end < text.length; end++) {
          if (text[end] === '(') depth++;
          else if (text[end] === ')' && --depth === 0) break;
        }
        const call = text.slice(at, end + 1);
        // A category, a status it is told by, options spread that carry one, or
        // the structured errors of other transports, which carry theirs.
        if (
          !/\bcategory\b|\bstatusCode\b|\.\.\.|\berrors\b|^createFailedReceipt\(receiptError/.test(
            call,
          )
        ) {
          const line = text.slice(0, at).split('\n').length;
          unnamed.push(`${path.relative(root, file)}:${line}`);
        }
        at = text.indexOf('createFailedReceipt(', end);
      }
    }
    assert.deepStrictEqual(unnamed, []);
  });
});

describe('Errors', () => {
  const { MailerRangeError, MailerTypeError } = require('../../src/core/errors.js');

  it('should give a refusal of a converter the code ALX_ERR_UNSUPPORTED, a RangeError still', () => {
    const { RefusalError, refusalFailure } = require('../../src/internal/refusal.js');
    const refusal = new RefusalError('Plunk takes at most five attachments.');
    assert.ok(refusal instanceof MailerRangeError);
    assert.ok(refusal instanceof RangeError);
    assert.strictEqual(refusal.name, 'MailerRangeError');
    assert.strictEqual(refusal.code, 'ALX_ERR_UNSUPPORTED');
    assert.strictEqual(refusal.message, 'Plunk takes at most five attachments.');
    const receipt = refusalFailure('plunk', refusal);
    assert.strictEqual(receipt.errors[0].category, 'unsupported');
    assert.strictEqual(receipt.retryable, false);
  });

  it('should give an invalid message of a channel the code ALX_ERR_INVALID_MESSAGE', () => {
    const {
      InvalidMessageError,
      channelFailure,
    } = require('../../src/internal/channel/failure.js');
    const cause = new Error('the cause');
    const invalid = new InvalidMessageError('A text of Slack is at most 40000 characters.', {
      cause,
    });
    assert.ok(invalid instanceof MailerTypeError);
    assert.ok(invalid instanceof TypeError);
    assert.strictEqual(invalid.code, 'ALX_ERR_INVALID_MESSAGE');
    assert.strictEqual(invalid.cause, cause);
    const receipt = channelFailure('slack', 'slack', invalid);
    assert.strictEqual(receipt.errors[0].category, 'validation');
    assert.strictEqual(receipt.channel, 'slack');
  });

  it('should refuse what JSON has not with the code of the caller', () => {
    const { toJson } = require('../../src/internal/json.js');
    const { createChannelMessage } = require('../../src/channels/index.js');
    assert.throws(() => toJson({ at: new Date(0) }, 'context'), {
      name: 'MailerTypeError',
      code: 'ALX_ERR_INVALID_ARGUMENT',
      message: 'context.at is a Date; pass an ISO string, which JSON has not.',
    });
    assert.throws(() => toJson([Number.NaN], 'payload', 'ALX_ERR_INVALID_MESSAGE'), {
      code: 'ALX_ERR_INVALID_MESSAGE',
      message: 'payload[0] is NaN, which JSON has not.',
    });
    assert.throws(
      () => createChannelMessage({ channel: 'slack', text: 'Hi', payload: { at: new Map() } }),
      { name: 'MailerTypeError', code: 'ALX_ERR_INVALID_MESSAGE', message: /payload\.at/ },
    );
  });

  it('should refuse a key of a message, or of what the caller names by its code', () => {
    const { checkKey } = require('../../src/internal/message-checks.js');
    assert.throws(() => checkKey('', 'tenantId'), {
      code: 'ALX_ERR_INVALID_MESSAGE',
      message: 'tenantId must be a string of 1 to 256 characters.',
    });
    assert.throws(() => checkKey('a\u0000b', 'locale', 'ALX_ERR_INVALID_ARGUMENT'), {
      name: 'MailerTypeError',
      code: 'ALX_ERR_INVALID_ARGUMENT',
    });
  });

  it('should refuse a source, a handler or a text of the wrong kind by their codes', () => {
    const { createPollingDriver } = require('../../src/internal/polling-driver.js');
    const { countSegments } = require('../../src/internal/channel/segments.js');
    const noop = async () => undefined;
    const source = {
      id: 'memory',
      enqueue: noop,
      reserve: noop,
      extend: noop,
      ack: noop,
      retry: noop,
      fail: noop,
      release: noop,
    };
    assert.throws(() => createPollingDriver({ ...source, ack: undefined }), {
      name: 'MailerTypeError',
      code: 'ALX_ERR_INVALID_CONFIG',
      message: 'A queue source has ack(): memory',
    });
    assert.throws(() => createPollingDriver(source).consume('handler'), {
      name: 'MailerTypeError',
      code: 'ALX_ERR_INVALID_ARGUMENT',
      message: 'consume() needs a handler.',
    });
    assert.throws(() => countSegments(42), {
      name: 'MailerTypeError',
      code: 'ALX_ERR_INVALID_ARGUMENT',
      message: 'countSegments needs a string.',
    });
  });
});

describe('Polling driver', () => {
  const { createPollingDriver } = require('../../src/internal/polling-driver.js');
  const noop = async () => undefined;
  const sourceOf = (extra) => ({
    id: 'memory',
    enqueue: noop,
    reserve: async () => ({}),
    extend: async () => true,
    ack: noop,
    retry: noop,
    fail: noop,
    release: noop,
    ...extra,
  });
  const lease = { job: { id: 'j1', attempt: 1, maxAttempts: 3 }, token: 't' };

  it('should wait its own interval when the sleep it is given fails, not loop on reserve', async () => {
    let reserves = 0;
    const records = [];
    const source = sourceOf({
      reserve: async () => {
        reserves++;
        return {};
      },
    });
    const driver = createPollingDriver(source, {
      pollIntervalMilliseconds: 20,
      sleep: async () => {
        throw new Error('a broken sleep');
      },
      logger: { warn: (_record, message) => records.push(message) },
    });
    const consumer = driver.consume(async () => ({ type: 'ack' }));
    await new Promise((resolve) => setTimeout(resolve, 100));
    await consumer.close();
    assert.ok(reserves <= 10, `${reserves} reserves in 100 ms`);
    assert.ok(records.includes('queue.sleep_failed'));
  });

  it('should keep a lease with one extend in flight at a time, however slow the store', async () => {
    let inFlight = 0;
    let most = 0;
    let given = false;
    const source = sourceOf({
      reserve: async () => {
        if (given) return {};
        given = true;
        return { lease };
      },
      extend: async () => {
        inFlight++;
        most = Math.max(most, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 25));
        inFlight--;
        return true;
      },
    });
    const driver = createPollingDriver(source, { leaseMilliseconds: 30, logger: false });
    const consumer = driver.consume(async () => {
      await new Promise((resolve) => setTimeout(resolve, 120));
      return { type: 'ack' };
    });
    await new Promise((resolve) => setTimeout(resolve, 160));
    await consumer.close();
    assert.strictEqual(most, 1);
  });

  it('should close the subscription of the source when the signal of the consumer aborts', async () => {
    let unsubscribed = 0;
    const source = sourceOf({ subscribe: () => () => unsubscribed++ });
    const driver = createPollingDriver(source, { pollIntervalMilliseconds: 5 });
    const controller = new AbortController();
    const consumer = driver.consume(async () => ({ type: 'ack' }), { signal: controller.signal });
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.strictEqual(unsubscribed, 1);
    // close() after the lanes ended closes nothing twice.
    await consumer.close();
    assert.strictEqual(unsubscribed, 1);
  });
});
