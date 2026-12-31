// Not ported: tests of ./sinch against a stubbed fetch: the message of the
// Conversation API, the token of its access key, and the categories of its
// errors.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createChannelMessage } = require('../../src/channels/index.js');
const { SinchTransport } = require('../../src/sinch/index.js');
const { json, stubFetch } = require('../helpers/providers/fetch.js');

const NOW = Date.parse('2026-12-31T10:00:00Z');
const TOKEN_URL = 'https://auth.sinch.com/oauth2/token';
const PROJECT_URL = 'https://us.conversation.api.sinch.com/v1/projects/project-1';
const transport = (config = {}) =>
  new SinchTransport({
    projectId: 'project-1',
    appId: '01APP',
    keyId: 'key-1',
    keySecret: 'sinch-key-secret',
    from: '+15550001111',
    retries: 0,
    now: () => NOW,
    ...config,
  });
const sms = (fields = {}) =>
  createChannelMessage({
    channel: 'sms',
    to: '+15559876543',
    text: 'Hello from Sinch!',
    ...fields,
  });
const taken = (id = '01FVAWD1JP5PPB3KEZCBKGN0ES') =>
  json({ message_id: id, accepted_time: '2026-12-31T10:00:00.000Z' });
const refused = (code, status, message = 'x') => json({ error: { code, message, status } }, code);
// A fetch that answers the token endpoint, and the API with `respond`.
const stub = (t, respond) => {
  const tokens = [];
  const requests = stubFetch(t, (request, index) => {
    if (request.url === TOKEN_URL) {
      tokens.push(request);
      return json({ access_token: `token-${tokens.length}`, expires_in: 3599 });
    }
    return respond(request, index);
  });
  return { tokens, sent: () => requests.filter((request) => request.url !== TOKEN_URL) };
};

describe('Sinch', () => {
  it('should send an SMS as a message of the app, with the token of the access key', async (t) => {
    const { tokens, sent } = stub(t, () => taken());
    const receipt = await transport().send(sms());
    assert.strictEqual(tokens.length, 1);
    assert.strictEqual(
      tokens[0].headers.get('authorization'),
      `Basic ${Buffer.from('key-1:sinch-key-secret').toString('base64')}`,
    );
    assert.strictEqual(tokens[0].body, 'grant_type=client_credentials');
    const [request] = sent();
    assert.strictEqual(request.url, `${PROJECT_URL}/messages:send`);
    assert.strictEqual(request.method, 'POST');
    assert.strictEqual(request.headers.get('authorization'), 'Bearer token-1');
    assert.strictEqual(request.headers.get('content-type'), 'application/json');
    assert.strictEqual(request.redirect, 'manual');
    assert.deepStrictEqual(request.json, {
      app_id: '01APP',
      recipient: {
        identified_by: { channel_identities: [{ channel: 'SMS', identity: '15559876543' }] },
      },
      message: { text_message: { text: 'Hello from Sinch!' } },
      channel_priority_order: ['SMS'],
      channel_properties: { SMS_SENDER: '+15550001111' },
    });
    assert.deepStrictEqual(receipt, {
      successful: true,
      messageId: '01FVAWD1JP5PPB3KEZCBKGN0ES',
      provider: 'sinch',
      channel: 'sms',
      state: 'accepted',
      segments: 1,
    });
    t.mock.restoreAll();
    const regional = stub(t, () => taken());
    await transport({ region: 'eu', projectId: 'a/b' }).send(sms());
    assert.strictEqual(
      regional.sent()[0].url,
      'https://eu.conversation.api.sinch.com/v1/projects/a%2Fb/messages:send',
    );
  });

  it('should carry the sender, the expiry, the priority, the reference and the payload', async (t) => {
    const { sent } = stub(t, () => taken());
    await transport({ callbackUrl: 'https://example.com/sinch/dlr' }).send(
      sms({
        from: 'Other',
        text: 'Привіт'.repeat(20),
        expiresAt: new Date(NOW + 600_000),
        priority: 'high',
        metadata: { correlationId: 'order-42' },
        payload: {
          channel_properties: { SMS_FLASH_MESSAGE: 'true' },
          processing_strategy: 'DISPATCH_ONLY',
        },
      }),
    );
    const { app_id: _app, recipient: _recipient, message, ...rest } = sent()[0].json;
    assert.strictEqual(message.text_message.text, 'Привіт'.repeat(20));
    assert.deepStrictEqual(rest, {
      channel_priority_order: ['SMS'],
      channel_properties: { SMS_SENDER: 'Other', SMS_FLASH_MESSAGE: 'true' },
      queue: 'HIGH_PRIORITY',
      ttl: '600s',
      message_metadata: 'order-42',
      callback_url: 'https://example.com/sinch/dlr',
      processing_strategy: 'DISPATCH_ONLY',
    });
    // Three days or more are the default of Sinch; less than its least, that.
    const receipt = await transport({ from: undefined }).send(
      sms({ text: 'Привіт'.repeat(20), expiresAt: new Date(NOW + 4 * 86_400_000) }),
    );
    assert.strictEqual(receipt.segments, 2, 'counted here, as Sinch tells none');
    assert.strictEqual(sent()[1].json.ttl, undefined);
    assert.strictEqual(sent()[1].json.channel_properties, undefined);
    await transport().send(sms({ expiresAt: new Date(NOW + 1000) }));
    assert.strictEqual(sent()[2].json.ttl, '3s');
  });

  it('should ask for the token once for many sends, and again after a 401', async (t) => {
    let isRefused = false;
    const { tokens, sent } = stub(t, (request) => {
      if (isRefused && request.headers.get('authorization') === 'Bearer token-1') {
        return refused(401, 'UNAUTHENTICATED');
      }
      return taken();
    });
    const sinch = transport({ retries: 1 });
    await Promise.all([sinch.send(sms()), sinch.send(sms())]);
    assert.strictEqual(tokens.length, 1);
    isRefused = true;
    assert.strictEqual((await sinch.send(sms())).successful, true);
    assert.strictEqual(tokens.length, 2);
    assert.strictEqual(sent().at(-1).headers.get('authorization'), 'Bearer token-2');
  });

  it('should tell an error by its status, in `error` or bare', async (t) => {
    const cases = [
      [refused(400, 'INVALID_ARGUMENT'), 'validation', false, 'INVALID_ARGUMENT'],
      [refused(401, 'UNAUTHENTICATED'), 'auth', false, 'UNAUTHENTICATED'],
      [refused(403, 'UNAUTHORIZED'), 'configuration', false, 'UNAUTHORIZED'],
      [refused(404, 'NOT_FOUND'), 'configuration', false, 'NOT_FOUND'],
      [
        json({ code: 404, message: 'x', status: 'NOT_FOUND' }, 404),
        'configuration',
        false,
        'NOT_FOUND',
      ],
      [json({}, 429, { 'retry-after': '1' }), 'rate-limit', true, 'http_429'],
      // A 500 may come once the SMS was taken, which nothing dedupes, so it is
      // of unknown delivery and not sent again; a 503 is.
      [refused(500, 'INTERNAL'), 'server-error', false, 'INTERNAL'],
      [refused(503, 'UNAVAILABLE'), 'server-error', true, 'UNAVAILABLE'],
    ];
    for (const [response, category, retryable, code] of cases) {
      t.mock.restoreAll();
      stub(t, () => response.clone());
      const receipt = await transport().send(sms());
      assert.strictEqual(receipt.errors[0].category, category, code);
      assert.strictEqual(receipt.retryable, retryable, code);
      assert.strictEqual(receipt.errors[0].code, `sinch.${code}`, code);
    }
    t.mock.restoreAll();
    stub(t, () => refused(400, 'INVALID_ARGUMENT', 'app_id is not a ULID'));
    assert.match((await transport().send(sms())).errorMessages[0], /Sinch: app_id is not a ULID/);
  });

  it('should fail the send as auth on a key Sinch refuses, nothing sent', async (t) => {
    const requests = stubFetch(t, () =>
      json({ error: 'invalid_client', error_description: 'Client authentication failed' }, 401),
    );
    const receipt = await transport({ retries: 3 }).send(sms());
    assert.strictEqual(receipt.errors[0].category, 'auth');
    assert.strictEqual(receipt.retryable, false);
    assert.strictEqual(receipt.deliveryUnknown, undefined);
    assert.match(receipt.errorMessages[0], /Sinch refused the token of the access key/);
    assert.deepStrictEqual(
      requests.map(({ url }) => url),
      [TOKEN_URL],
    );
  });

  it('should take an answer with no id as of unknown delivery, and not send again after a lost answer', async (t) => {
    stub(t, () => json({}));
    assert.strictEqual((await transport().send(sms())).deliveryUnknown, true);
    t.mock.restoreAll();
    const { sent } = stub(t, () => {
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
      });
    });
    assert.strictEqual((await transport({ retries: 3 }).send(sms())).deliveryUnknown, true);
    assert.strictEqual(sent().length, 1);
  });

  it('should fail what an SMS cannot be before any request', async (t) => {
    const requests = stubFetch(t, () => taken());
    const cases = [
      [sms({ text: 'x'.repeat(2001) }), 'validation', /more than 2000/],
      [sms({ text: undefined, payload: { tag: 'x' } }), 'validation', /needs a text/],
      [sms({ media: [{ url: 'https://example.com/a.png' }] }), 'unsupported', /no media/],
      [
        sms({ buttons: [{ type: 'url', text: 'x', url: 'https://example.com/' }] }),
        'unsupported',
        /no buttons/,
      ],
      [sms({ payload: { recipient: {} } }), 'validation', /cannot set recipient/],
      [sms({ payload: { message: {} } }), 'validation', /cannot set message/],
      [sms({ payload: { app_id: 'x' } }), 'validation', /cannot set app_id/],
      [
        createChannelMessage({ channel: 'whatsapp', to: '+15559876543', text: 'x' }),
        'unsupported',
        /not messages of whatsapp/,
      ],
    ];
    for (const [message, category, pattern] of cases) {
      const receipt = await transport().send(message);
      assert.strictEqual(receipt.errors[0].category, category, String(pattern));
      assert.match(receipt.errorMessages[0], pattern);
    }
    assert.strictEqual(requests.length, 0);
  });

  it('should check the options when made, the secret never shown', () => {
    // The region is a part of the host the token is sent to.
    assert.throws(() => transport({ region: 'evil.example/' }), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /region must be one of/,
    });
    assert.throws(() => transport({ callbackUrl: 'http://example.com/dlr' }), TypeError);
    assert.throws(() => transport({ baseUrl: 'http://api.example.com' }), TypeError);
    assert.throws(() => transport({ tokenUrl: 'http://auth.example.com' }), TypeError);
    for (const name of ['projectId', 'appId', 'keyId', 'keySecret']) {
      assert.throws(() => transport({ [name]: undefined }), new RegExp(`needs ${name}`));
    }
    assert.ok(!JSON.stringify(transport()).includes('sinch-key-secret'));
  });

  it('should read the app in verify, and fail it on an app of another project', async (t) => {
    const { sent } = stub(t, () => json({ id: '01APP', channel_credentials: [] }));
    await transport().verify();
    assert.strictEqual(sent()[0].url, `${PROJECT_URL}/apps/01APP`);
    assert.strictEqual(sent()[0].method, 'GET');
    assert.strictEqual(sent()[0].headers.get('authorization'), 'Bearer token-1');
    t.mock.restoreAll();
    stub(t, () => refused(404, 'NOT_FOUND'));
    await assert.rejects(transport().verify(), (error) => error.statusCode === 404);
  });
});
