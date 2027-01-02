// Not ported: the delivery matrix of the providers of the channels, the
// contracts of tests/unit/delivery.test.js with a message of each channel: a
// provider that may have taken a request is never sent it again without a
// key, a refused connection is, the wait a provider asks for is read, and
// neither a secret nor the recipient reaches a log.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { inspect } = require('node:util');
const { channelProviders } = require('../helpers/delivery/channels.js');

// A provider with a key sends an ambiguous request again, under the key.
const expectedRequests = (provider) => (provider.keyed === true ? 2 : 1);

const failed = (code) =>
  new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) });

const unreadable = () =>
  new Response(
    new ReadableStream({
      pull(controller) {
        controller.error(new Error('Connection reset while reading the body.'));
      },
    }),
    { status: 200 },
  );

describe('Delivery of the channels', () => {
  it('should take a 2xx with an unreadable body as sent once, of unknown delivery', async (t) => {
    for (const provider of channelProviders) {
      let requests = 0;
      const fetch = async () => {
        requests++;
        return unreadable();
      };
      const receipt = await provider.create({ fetch }).send(provider.message());
      assert.strictEqual(requests, expectedRequests(provider), provider.name);
      assert.strictEqual(receipt.successful, false, provider.name);
      assert.strictEqual(receipt.deliveryUnknown, true, provider.name);
      assert.strictEqual(receipt.deliveryUnknownReason, 'unreadable-answer', provider.name);
      assert.strictEqual(receipt.retryable, false, provider.name);
      assert.strictEqual(receipt.channel, provider.message().channel, provider.name);
    }
    t.mock.restoreAll();
  });

  it('should not send a lost request again without a key, but a refused one', async () => {
    for (const provider of channelProviders) {
      for (const code of ['ECONNRESET', 'ECONNREFUSED']) {
        let requests = 0;
        const fetch = async () => {
          requests++;
          throw failed(code);
        };
        const receipt = await provider.create({ fetch }).send(provider.message());
        if (code === 'ECONNREFUSED') {
          assert.strictEqual(requests, 2, `${provider.name} ${code}`);
          assert.strictEqual(receipt.deliveryUnknown, undefined, `${provider.name} ${code}`);
          assert.strictEqual(receipt.retryable, true, `${provider.name} ${code}`);
        } else {
          assert.strictEqual(requests, expectedRequests(provider), `${provider.name} ${code}`);
          assert.strictEqual(receipt.deliveryUnknown, true, `${provider.name} ${code}`);
          assert.strictEqual(
            receipt.deliveryUnknownReason,
            'lost-answer',
            `${provider.name} ${code}`,
          );
        }
      }
    }
  });

  it('should not send again without a key a send that times out, of unknown delivery', async () => {
    for (const provider of channelProviders) {
      let requests = 0;
      const fetch = (_url, init) => {
        requests++;
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
        });
      };
      const receipt = await provider.create({ fetch, timeout: 20 }).send(provider.message());
      assert.strictEqual(requests, expectedRequests(provider), provider.name);
      assert.strictEqual(receipt.deliveryUnknown, true, provider.name);
      assert.strictEqual(receipt.deliveryUnknownReason, 'timeout', provider.name);
    }
  });

  // A 500 or a 502 may come once the provider took the message: without a key
  // it is not sent again, which would send it twice, but by a provider whose
  // retries its API dedupes or makes harmless (`retries5xx`).
  it('should not send again without a key after a 500 or a 502', async () => {
    for (const provider of channelProviders) {
      for (const status of [500, 502]) {
        let requests = 0;
        const fetch = async () => {
          requests++;
          return requests === 1 ? new Response('Internal error', { status }) : provider.ok();
        };
        const receipt = await provider.create({ fetch }).send(provider.message());
        const resent = provider.keyed === true || provider.retries5xx === true;
        const name = `${provider.name} ${status}`;
        assert.strictEqual(requests, resent ? 2 : 1, name);
        assert.strictEqual(receipt.successful, resent, name);
        if (!resent) {
          assert.strictEqual(receipt.deliveryUnknown, true, name);
          assert.strictEqual(receipt.deliveryUnknownReason, 'server-error', name);
          assert.strictEqual(receipt.retryable, false, name);
        }
      }
    }
  });

  // A 503 of an SMS API says it took nothing: it is sent again.
  it('should send again after a 503 of an SMS API', async () => {
    for (const provider of channelProviders) {
      if (provider.message().channel !== 'sms' || provider.keyed === true) continue;
      let requests = 0;
      const fetch = async () => {
        requests++;
        return requests === 1 ? new Response('Unavailable', { status: 503 }) : provider.ok();
      };
      const receipt = await provider.create({ fetch }).send(provider.message());
      assert.strictEqual(requests, 2, provider.name);
      assert.strictEqual(receipt.successful, true, provider.name);
    }
  });

  it('should read the wait a provider asks for, and return a long one', async () => {
    for (const provider of channelProviders) {
      let requests = 0;
      const fetch = async () => {
        requests++;
        return provider.rateLimited(120);
      };
      const receipt = await provider.create({ fetch }).send(provider.message());
      // Beyond half a minute the send does not wait: the queue does.
      assert.strictEqual(requests, 1, provider.name);
      assert.strictEqual(receipt.successful, false, provider.name);
      assert.strictEqual(receipt.retryable, true, provider.name);
      assert.strictEqual(receipt.errors[0].category, 'rate-limit', provider.name);
      assert.strictEqual(receipt.errors[0].retryAfterMilliseconds, 120_000, provider.name);
      const answers = [provider.rateLimited(0), provider.ok()];
      const heard = [];
      const again = await provider
        .create({ fetch: async () => answers.shift() })
        .send(provider.message(), { onRetry: (event) => heard.push(event.attempt) });
      assert.strictEqual(again.successful, true, provider.name);
      assert.deepStrictEqual(heard, [1], provider.name);
    }
  });

  it('should not follow a redirect, nor retry it', async () => {
    for (const provider of channelProviders) {
      const seen = [];
      const fetch = async (url, init) => {
        seen.push(init.redirect);
        return new Response(null, { status: 302, headers: { Location: 'https://evil.example/' } });
      };
      const receipt = await provider.create({ fetch }).send(provider.message());
      assert.deepStrictEqual(seen, ['manual'], provider.name);
      assert.strictEqual(receipt.successful, false, provider.name);
    }
  });

  it('should make a provider refuse a plain HTTP URL but to this machine', () => {
    for (const provider of channelProviders) {
      // A provider of no base URL holds its recipient's URL to https instead.
      if (provider.insecure !== undefined) {
        assert.throws(provider.insecure, TypeError, provider.name);
        continue;
      }
      assert.throws(() => provider.create({ baseUrl: 'http://api.example.com' }), TypeError);
      assert.doesNotThrow(() => provider.create({ baseUrl: 'http://127.0.0.1:8081' }));
    }
  });

  it('should refuse a 2xx body longer than 4 MiB, of unknown delivery', async () => {
    for (const provider of channelProviders) {
      const fetch = async () =>
        new Response('x'.repeat(4 * 1024 * 1024 + 1), {
          status: 200,
          headers: { 'Content-Length': String(4 * 1024 * 1024 + 1) },
        });
      const receipt = await provider.create({ fetch }).send(provider.message());
      assert.strictEqual(receipt.successful, false, provider.name);
      assert.strictEqual(receipt.deliveryUnknown, true, provider.name);
    }
  });

  it('should keep the failure of fetch as the cause of the error', async () => {
    for (const provider of channelProviders) {
      const fetch = async () => {
        throw failed('ECONNREFUSED');
      };
      const receipt = await provider.create({ fetch, retries: 0 }).send(provider.message());
      assert.strictEqual(receipt.errors[0].category, 'network', provider.name);
    }
  });

  it('should make every transport request through the fetch it is given', async (t) => {
    const global = t.mock.method(globalThis, 'fetch', async () => {
      throw new Error('the global fetch');
    });
    for (const provider of channelProviders) {
      let calls = 0;
      const fetch = async () => {
        calls++;
        return provider.ok();
      };
      const receipt = await provider.create({ fetch }).send(provider.message());
      assert.strictEqual(receipt.successful, true, provider.name);
      assert.strictEqual(calls, 1, provider.name);
    }
    assert.strictEqual(global.mock.callCount(), 0);
  });

  it('should let no secret or recipient reach a log, a receipt or an inspection', async () => {
    for (const provider of channelProviders) {
      const records = [];
      const logger = {};
      for (const level of ['trace', 'debug', 'info', 'warn', 'error']) {
        logger[level] = (properties, text) => records.push({ level, properties, text });
      }
      const answers = [new Response('busy', { status: 503 }), provider.ok()];
      const fetch = async () => {
        const next = answers.shift() ?? provider.ok();
        if (next.status === 503) throw failed('ECONNREFUSED');
        return next;
      };
      const transport = provider.create({ fetch, logger });
      const receipt = await transport.send(provider.message());
      const seen = JSON.stringify(records) + JSON.stringify(receipt);
      const shown = JSON.stringify(transport) + inspect(transport, { depth: 5 });
      for (const secret of provider.secrets) {
        assert.ok(!seen.includes(secret), `${provider.name} logs a secret`);
        assert.ok(!shown.includes(secret), `${provider.name} shows a secret`);
      }
      assert.ok(!JSON.stringify(records).includes(provider.recipient), provider.name);
      assert.ok(records.length > 0, provider.name);
    }
  });

  it('should make every transport reject with the reason of an abort, before or during', async () => {
    for (const provider of channelProviders) {
      const seen = { requests: 0 };
      const fetch = (_url, init) => {
        seen.requests++;
        return new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
        });
      };
      const reason = new Error(`stopped ${provider.name}`);
      const early = new AbortController();
      early.abort(reason);
      await assert.rejects(
        provider.create({ fetch }).send(provider.message(), { signal: early.signal }),
        (error) => error === reason,
      );
      assert.strictEqual(seen.requests, 0, provider.name);
      const late = new AbortController();
      const sending = provider.create({ fetch }).send(provider.message(), { signal: late.signal });
      while (seen.requests === 0) await new Promise((resolve) => setImmediate(resolve));
      late.abort(reason);
      await assert.rejects(sending, (error) => error === reason);
    }
  });

  it('should refuse a message past its expiresAt, not send it', async () => {
    // Before: eight of the transports read no expiresAt, and sent a code of
    // sign-in held past its end in a queue; the others handed the provider a
    // time to live already over.
    const { createChannelMessage } = require('../../src/channels/index.js');
    for (const provider of channelProviders) {
      let requests = 0;
      const fetch = async () => {
        requests++;
        return provider.ok();
      };
      const message = provider.message();
      const expired = createChannelMessage({ ...message, expiresAt: new Date(Date.now() - 1000) });
      const receipt = await provider.create({ fetch }).send(expired);
      assert.strictEqual(receipt.successful, false, provider.name);
      assert.strictEqual(receipt.errors[0].category, 'validation', provider.name);
      assert.strictEqual(receipt.retryable, false, provider.name);
      assert.match(receipt.errorMessages[0], /the message expired at/, provider.name);
      assert.strictEqual(requests, 0, provider.name);
      // One that has not expired goes.
      const live = createChannelMessage({ ...message, expiresAt: new Date(Date.now() + 600_000) });
      assert.strictEqual(
        (await provider.create({ fetch }).send(live)).successful,
        true,
        provider.name,
      );
    }
  });

  it('should refuse a message scheduled for later, not send it at once', async () => {
    // Before (C7): every transport of a channel read no scheduledAt and sent
    // the message at once, reported sent.
    const { createChannelMessage } = require('../../src/channels/index.js');
    for (const provider of channelProviders) {
      let requests = 0;
      const fetch = async () => {
        requests++;
        return provider.ok();
      };
      const message = provider.message();
      const scheduled = createChannelMessage({
        ...message,
        scheduledAt: new Date(Date.now() + 3_600_000),
      });
      const receipt = await provider.create({ fetch }).send(scheduled);
      assert.strictEqual(receipt.successful, false, provider.name);
      assert.strictEqual(receipt.errors[0].category, 'unsupported', provider.name);
      assert.match(receipt.errorMessages[0], /cannot schedule/, provider.name);
      assert.strictEqual(requests, 0, provider.name);
    }
  });

  it('should send no message of another channel through a transport', async () => {
    const { createMessage } = require('../../index.js');
    for (const provider of channelProviders) {
      let requests = 0;
      const fetch = async () => {
        requests++;
        return provider.ok();
      };
      const email = createMessage({
        from: 'a@example.com',
        to: 'b@example.com',
        subject: 's',
        content: { text: 't' },
      });
      const receipt = await provider.create({ fetch }).send(email);
      assert.strictEqual(receipt.successful, false, provider.name);
      assert.strictEqual(receipt.errors[0].category, 'unsupported', provider.name);
      assert.strictEqual(requests, 0, provider.name);
    }
  });

  it('should send a lost request again, the same, from a provider with a key', async () => {
    for (const provider of channelProviders) {
      if (provider.keyed !== true) continue;
      const bodies = [];
      const fetch = async (_url, init) => {
        bodies.push(
          typeof init.body === 'string' ? init.body : JSON.stringify([...init.body.keys()]),
        );
        if (bodies.length === 1) throw failed('ECONNRESET');
        return provider.ok();
      };
      const receipt = await provider.create({ fetch }).send(provider.message());
      assert.strictEqual(receipt.successful, true, provider.name);
      assert.strictEqual(bodies.length, 2, provider.name);
      assert.strictEqual(bodies[0], bodies[1], provider.name);
    }
  });

  it('should keep no answer naming the number in the error of an API of phone numbers', async () => {
    // Before: the JSON of the answer, whose message names the number refused
    // (Twilio's 21211, the Message of AWS), was kept whole in providerDetails.
    for (const provider of channelProviders) {
      if (!['sms', 'rcs', 'whatsapp'].includes(provider.message().channel)) continue;
      const fetch = async () =>
        Response.json(
          {
            code: 21211,
            message: "The 'To' number 380671234567 is not a valid phone number.",
            Message: 'Invalid destination 380671234567',
            text: 'Invalid destination 380671234567',
          },
          { status: 400 },
        );
      const receipt = await provider.create({ fetch }).send(provider.message());
      assert.strictEqual(receipt.successful, false, provider.name);
      for (const receiptError of receipt.errors) {
        assert.ok(
          !JSON.stringify(receiptError.providerDetails ?? {}).includes('380671234567'),
          provider.name,
        );
      }
    }
  });

  it('should name no number written without its + in the log of a retry', async () => {
    // Before: the log of a retry was redacted of addresses and numbers with a +
    // alone, and the answers of the APIs of SMS name the number without it.
    for (const provider of channelProviders) {
      if (provider.message().channel !== 'sms' || provider.keyed === true) continue;
      const records = [];
      const logger = { debug: (properties) => records.push(properties) };
      let requests = 0;
      const fetch = async () =>
        ++requests === 1
          ? Response.json(
              { message: 'Busy for 380671234567', Message: 'Busy for 380671234567' },
              { status: 503 },
            )
          : provider.ok();
      const receipt = await provider.create({ fetch, logger }).send(provider.message());
      assert.strictEqual(receipt.successful, true, provider.name);
      assert.ok(records.length > 0, provider.name);
      assert.ok(
        !JSON.stringify(records).includes('380671234567'),
        `${provider.name} ${JSON.stringify(records)}`,
      );
    }
  });
});
