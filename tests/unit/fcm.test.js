// Not ported: tests of ./fcm against a stubbed fetch, the cases of thinwrap's
// spec of its FCM connector (the body of messages:send, its oneof of
// targets, the categories of its statuses) rewritten for this transport, and
// those of its token, its platforms, its error codes and bugs.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { createChannelMessage } = require('../../src/channels/index.js');
const { FcmTransport } = require('../../src/fcm/index.js');
const { json, stubFetch } = require('../helpers/providers/fetch.js');

const KEY = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
  type: 'pkcs8',
  format: 'pem',
});
const ACCOUNT = {
  type: 'service_account',
  project_id: 'shop-app-1',
  client_email: 'push@shop-app-1.iam.gserviceaccount.com',
  private_key: KEY,
};
const NOW = Date.parse('2026-11-08T10:00:00Z');
const SEND_URL = 'https://fcm.googleapis.com/v1/projects/shop-app-1/messages:send';
const transport = (config = {}) =>
  new FcmTransport({ serviceAccount: ACCOUNT, retries: 0, now: () => NOW, ...config });
const push = (fields = {}) =>
  createChannelMessage({
    channel: 'push',
    to: { token: 'device-1' },
    title: 'Shipped',
    text: 'Order A-1',
    ...fields,
  });
const named = (name = 'projects/shop-app-1/messages/0:1') => json({ name });
const fcmError = (status, httpStatus, errorCode, extra = []) =>
  json(
    {
      error: {
        code: httpStatus,
        message: `${errorCode ?? status}`,
        status,
        details: [
          ...(errorCode === undefined
            ? []
            : [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode }]),
          ...extra,
        ],
      },
    },
    httpStatus,
  );
// A fetch that answers the token endpoint, and the provider with `respond`.
const stub = (t, respond) => {
  const tokens = [];
  const requests = stubFetch(t, (request, index) => {
    if (request.url.startsWith('https://oauth2.googleapis.com/')) {
      tokens.push(new URLSearchParams(request.body));
      return json({ access_token: `ya29.token-${tokens.length}`, expires_in: 3600 });
    }
    return respond(request, index);
  });
  return { tokens, sends: () => requests.filter((request) => request.url === SEND_URL) };
};

describe('FCM', () => {
  it('should send a push as messages:send with the token of the service account', async (t) => {
    const { tokens, sends } = stub(t, () => named());
    const receipt = await transport().send(push({ data: { order: 'A-1' } }));
    assert.strictEqual(tokens.length, 1);
    assert.strictEqual(tokens[0].get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
    const [sent] = sends();
    assert.strictEqual(sent.headers.get('authorization'), 'Bearer ya29.token-1');
    assert.deepStrictEqual(sent.json, {
      message: {
        token: 'device-1',
        notification: { title: 'Shipped', body: 'Order A-1' },
        data: { order: 'A-1' },
      },
    });
    assert.deepStrictEqual(receipt, {
      successful: true,
      messageId: 'projects/shop-app-1/messages/0:1',
      provider: 'fcm',
      channel: 'push',
      state: 'sent',
    });
  });

  it('should ask for the token once for many sends, and again after a 401', async (t) => {
    // Before (T3): thinwrap made a token for every send without a cache of the
    // application's.
    let count = 0;
    const { tokens, sends } = stub(t, () =>
      ++count === 4 ? fcmError('UNAUTHENTICATED', 401) : named(),
    );
    const fcm = transport();
    await Promise.all([fcm.send(push()), fcm.send(push()), fcm.send(push())]);
    assert.strictEqual(tokens.length, 1);
    const refused = await fcm.send(push());
    assert.strictEqual(refused.errors[0].category, 'auth');
    await fcm.send(push());
    assert.strictEqual(tokens.length, 2);
    assert.strictEqual(sends().at(-1).headers.get('authorization'), 'Bearer ya29.token-2');
  });

  it('should tell its logger of a token Google did not give anew, and no one with logger: false', async (t) => {
    const warned = [];
    t.mock.method(process, 'emitWarning', (_text, options) => warned.push(options?.code));
    t.mock.method(console, 'warn', (...args) => warned.push(args));
    let tokens = 0;
    stubFetch(t, (request) => {
      if (!request.url.startsWith('https://oauth2.googleapis.com/')) return named();
      tokens++;
      // The second token of each transport, asked for near the end of the
      // first, finds the endpoint down: the one held serves.
      if (tokens % 2 === 0) throw new TypeError('fetch failed');
      return json({ access_token: `ya29.token-${tokens}`, expires_in: 3600 });
    });
    const records = [];
    const logger = { warn: (properties, message) => records.push({ ...properties, message }) };
    const receipts = [];
    for (const config of [{ logger }, { logger: false }]) {
      let time = NOW;
      const sender = transport({ ...config, now: () => time });
      await sender.send(push());
      time = NOW + 57 * 60_000;
      receipts.push(await sender.send(push()));
      await new Promise((resolve) => setImmediate(resolve));
    }
    assert.equal(tokens, 4);
    assert.equal(receipts[0].successful, true);
    assert.deepEqual(receipts[1], receipts[0]);
    assert.deepEqual(
      records.map((record) => record.code),
      ['MAILER_TOKEN_REFRESH_FAILED'],
    );
    assert.match(records[0].message, /could not be made anew; the one held serves.*fetch failed/);
    assert.deepEqual(warned, [], 'no process warning, no console.warn');
  });

  it('should send a topic, a picture, the priority and the expiry on each platform', async (t) => {
    // Before (V16): visulima set the TTL on Android alone, so an iOS or a web
    // push outlived it.
    const { sends } = stub(t, () => named());
    await transport().send(
      push({
        to: { topic: 'news' },
        media: [{ url: 'https://example.com/a.png', contentType: 'image/png' }],
        priority: 'high',
        expiresAt: new Date(NOW + 3_600_000),
      }),
    );
    assert.deepStrictEqual(sends()[0].json.message, {
      topic: 'news',
      notification: { title: 'Shipped', body: 'Order A-1', image: 'https://example.com/a.png' },
      android: { priority: 'HIGH', ttl: '3600s' },
      apns: {
        headers: { 'apns-priority': '10', 'apns-expiration': String((NOW + 3_600_000) / 1000) },
      },
      webpush: { headers: { Urgency: 'high', TTL: '3600' } },
    });
    await transport().send(push({ priority: 'low', expiresAt: new Date(NOW + 1000) }));
    assert.deepStrictEqual(sends()[1].json.message.android, { priority: 'NORMAL', ttl: '1s' });
    assert.strictEqual(sends()[1].json.message.webpush.headers.Urgency, 'low');
    // Changed after C54: a push past its expiry is refused, not sent with a TTL of 0.
    const expired = await transport().send(push({ expiresAt: new Date(NOW - 1000) }));
    assert.strictEqual(expired.errors[0].category, 'validation');
    assert.strictEqual(sends().length, 2);
  });

  it('should give a push of data alone priority 5 on iOS, though high', async (t) => {
    // Before (C30): it had apns-priority 10, which FCM allows no payload of
    // data alone to iOS.
    const { sends } = stub(t, () => named());
    await transport().send(
      push({ title: undefined, text: undefined, data: { sync: '1' }, priority: 'high' }),
    );
    const { message } = sends()[0].json;
    assert.strictEqual(message.android.priority, 'HIGH');
    assert.strictEqual(message.apns.headers['apns-priority'], '5');
    assert.strictEqual(message.webpush.headers.Urgency, 'high');
  });

  it('should merge the payload over the message, key by key, but its target', async (t) => {
    const { sends } = stub(t, () => named());
    await transport().send(
      push({
        priority: 'high',
        payload: {
          android: { notification: { channel_id: 'orders' } },
          apns: { payload: { aps: { sound: 'default' } } },
          fcm_options: { analytics_label: 'orders' },
        },
      }),
    );
    const { message } = sends()[0].json;
    assert.deepStrictEqual(message.android, {
      priority: 'HIGH',
      notification: { channel_id: 'orders' },
    });
    assert.deepStrictEqual(message.apns, {
      headers: { 'apns-priority': '10' },
      payload: { aps: { sound: 'default' } },
    });
    assert.deepStrictEqual(message.fcm_options, { analytics_label: 'orders' });
  });

  it('should tell an error by its FcmError first, then its status', async (t) => {
    // Before (T5): thinwrap read the status alone, so an unregistered token and
    // a project not found were both an invalid recipient.
    const cases = [
      [fcmError('NOT_FOUND', 404, 'UNREGISTERED'), 'unregistered', 'fcm.UNREGISTERED', false],
      [
        fcmError('PERMISSION_DENIED', 403, 'SENDER_ID_MISMATCH'),
        'invalid-recipient',
        'fcm.SENDER_ID_MISMATCH',
        false,
      ],
      [
        fcmError('UNAUTHENTICATED', 401, 'THIRD_PARTY_AUTH_ERROR'),
        'configuration',
        'fcm.THIRD_PARTY_AUTH_ERROR',
        false,
      ],
      // Before (C98): `auth`, by its status, as if the service account were refused.
      [
        fcmError('PERMISSION_DENIED', 403, 'THIRD_PARTY_PERMISSION_DENIED'),
        'configuration',
        'fcm.THIRD_PARTY_PERMISSION_DENIED',
        false,
      ],
      [
        fcmError('INVALID_ARGUMENT', 400, 'INVALID_ARGUMENT'),
        'validation',
        'fcm.INVALID_ARGUMENT',
        false,
      ],
      [
        fcmError('INVALID_ARGUMENT', 400, 'INVALID_ARGUMENT', [
          {
            '@type': 'type.googleapis.com/google.rpc.BadRequest',
            fieldViolations: [
              { field: 'message.token', description: 'Invalid registration token' },
            ],
          },
        ]),
        'unregistered',
        'fcm.INVALID_TOKEN',
        false,
      ],
      [fcmError('NOT_FOUND', 404), 'configuration', 'fcm.NOT_FOUND', false],
      [fcmError('PERMISSION_DENIED', 403), 'auth', 'fcm.PERMISSION_DENIED', false],
      [
        fcmError('RESOURCE_EXHAUSTED', 429, 'QUOTA_EXCEEDED'),
        'rate-limit',
        'fcm.QUOTA_EXCEEDED',
        true,
      ],
      [fcmError('UNAVAILABLE', 503, 'UNAVAILABLE'), 'service-unavailable', 'fcm.UNAVAILABLE', true],
      [fcmError('INTERNAL', 500, 'INTERNAL'), 'server-error', 'fcm.INTERNAL', true],
    ];
    for (const [answer, category, code, retryable] of cases) {
      t.mock.restoreAll();
      stub(t, () => answer.clone());
      const receipt = await transport().send(push());
      assert.strictEqual(receipt.errors[0].category, category, code);
      assert.strictEqual(receipt.errors[0].code, code, code);
      assert.strictEqual(receipt.retryable, retryable, code);
    }
  });

  it('should tell a token that is none as unregistered by the words of FCM alone', async (t) => {
    // Before (C98): the answer Firebase documents to such a token, an FcmError
    // with no field named, was `validation`. FCM itself names the field.
    const refused = async (message, errorCode = 'INVALID_ARGUMENT') => {
      t.mock.restoreAll();
      const error = { code: 400, message, status: 'INVALID_ARGUMENT', details: [] };
      error.details.push({
        '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError',
        errorCode,
      });
      stub(t, () => json({ error }, 400));
      const receipt = await transport().send(push());
      assert.strictEqual(receipt.retryable, false);
      return [receipt.errors[0].category, receipt.errors[0].code];
    };
    assert.deepStrictEqual(
      await refused('The registration token is not a valid FCM registration token'),
      ['unregistered', 'fcm.INVALID_TOKEN'],
    );
    assert.deepStrictEqual(await refused('Android message is too big'), [
      'validation',
      'fcm.INVALID_ARGUMENT',
    ]);
  });

  it('should not send a lost answer again, but a 503, after its Retry-After', async (t) => {
    // Before (FB1): firebase-admin retried messages:send after ETIMEDOUT.
    const reset = () => {
      throw new TypeError('fetch failed', {
        cause: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }),
      });
    };
    const lost = stub(t, reset);
    const receipt = await transport({ retries: 3 }).send(push());
    assert.strictEqual(lost.sends().length, 1);
    assert.strictEqual(receipt.deliveryUnknown, true);
    t.mock.restoreAll();
    const busy = stub(t, (_request, index) =>
      index === 1
        ? json({ error: { code: 503, status: 'UNAVAILABLE', message: 'busy' } }, 503, {
            'Retry-After': '0',
          })
        : named(),
    );
    const again = await transport({ retries: 1 }).send(push());
    assert.strictEqual(again.successful, true);
    assert.strictEqual(busy.sends().length, 2);
  });

  it('should fail the send as auth on a token refused by Google, nothing sent', async (t) => {
    const requests = stubFetch(t, (request) =>
      request.url.startsWith('https://oauth2.googleapis.com/')
        ? json({ error: 'invalid_grant', error_description: 'Invalid JWT Signature.' }, 400)
        : named(),
    );
    const receipt = await transport().send(push());
    assert.strictEqual(receipt.successful, false);
    assert.strictEqual(receipt.errors[0].category, 'auth');
    assert.match(receipt.errorMessages[0], /Invalid JWT Signature/);
    assert.strictEqual(requests.filter((request) => request.url === SEND_URL).length, 0);
  });

  it('should report an answer without its name as of unknown delivery', async (t) => {
    stub(t, () => json({}));
    assert.strictEqual((await transport().send(push())).deliveryUnknown, true);
  });

  it('should fail what FCM would refuse before any request', async (t) => {
    const { sends } = stub(t, () => named());
    const subscription = {
      endpoint: 'https://push.example.com/x',
      keys: { p256dh: 'BOr0mUg', auth: 'c2VjcmV0' },
    };
    const cases = [
      [push({ data: { from: 'x' } }), 'validation', /key from of data/],
      [push({ data: { 'google.c': 'x' } }), 'validation', /starts with google\./],
      [push({ data: { 'gcm.notification.n': 'x' } }), 'validation', /starts with gcm\./],
      [push({ data: { message_type: 'x' } }), 'validation', /key message_type of data/],
      [push({ to: subscription }), 'unsupported', /subscription of Web Push/],
      [
        push({ buttons: [{ type: 'url', text: 'x', url: 'https://example.com/' }] }),
        'unsupported',
        /no buttons/,
      ],
      [
        push({ media: [{ content: new Uint8Array(1), contentType: 'image/png' }] }),
        'unsupported',
        /one picture/,
      ],
      [push({ payload: { topic: 'other' } }), 'validation', /cannot set topic/],
    ];
    for (const [sent, category, pattern] of cases) {
      const receipt = await transport().send(sent);
      assert.strictEqual(receipt.errors[0].category, category, String(pattern));
      assert.match(receipt.errorMessages[0], pattern);
      assert.strictEqual(receipt.channel, 'push');
    }
    assert.strictEqual(sends().length, 0);
  });

  it('should check the account and the project when made, never show them', () => {
    assert.throws(() => new FcmTransport({}), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /needs serviceAccount/,
    });
    assert.throws(
      () => new FcmTransport({ serviceAccount: { ...ACCOUNT, project_id: undefined } }),
      { code: 'ALX_ERR_INVALID_CONFIG', message: /needs projectId/ },
    );
    assert.throws(() => new FcmTransport({ serviceAccount: ACCOUNT, projectId: 'Bad/Path' }), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /needs projectId/,
    });
    assert.throws(
      () => new FcmTransport({ serviceAccount: { ...ACCOUNT, private_key: 'nope' } }),
      TypeError,
    );
    assert.throws(() => transport({ baseUrl: 'http://fcm.example.com' }), TypeError);
    assert.ok(!JSON.stringify(transport()).includes('PRIVATE KEY'));
  });

  it('should make verify a dry run to a topic, which sends nothing', async (t) => {
    const { sends } = stub(t, () => named('projects/shop-app-1/messages/fake'));
    await transport().verify();
    assert.deepStrictEqual(sends()[0].json, {
      validate_only: true,
      message: { topic: 'mailer-verify', data: { verify: '1' } },
    });
    t.mock.restoreAll();
    stub(t, () => fcmError('PERMISSION_DENIED', 403));
    await assert.rejects(transport().verify(), (error) => error.statusCode === 403);
  });

  it('should refuse a push over the 4096 bytes of FCM before any request', async (t) => {
    // Before: it was sent, for FCM to refuse as too large.
    const { sends } = stub(t, () => named());
    const big = await transport().send(push({ data: { blob: 'x'.repeat(4100) } }));
    assert.strictEqual(big.errors[0].category, 'validation');
    assert.match(big.errorMessages[0], /more than the 4096 of FCM/);
    assert.strictEqual(sends().length, 0);
    const fits = await transport().send(push({ data: { blob: 'x'.repeat(3900) } }));
    assert.strictEqual(fits.successful, true);
  });

  it('should count the keys and the values of a push, as FCM does, not its JSON', async (t) => {
    // Before (C99): the bytes of its JSON were counted, where a quote is two,
    // so data that held JSON was refused at half of what FCM takes.
    stub(t, () => named());
    const send = (length) =>
      transport().send(
        push({ title: undefined, text: undefined, data: { k: '"'.repeat(length) } }),
      );
    assert.strictEqual((await send(4095)).successful, true);
    const over = await send(4096);
    assert.match(over.errorMessages[0], /carries 4097 bytes/);
    const cyrillic = await transport().send(push({ data: { k: 'я'.repeat(2100) } }));
    assert.strictEqual(cyrillic.errors[0].category, 'validation');
  });

  it('should send the keys of data FCM takes, though they look like its own', async (t) => {
    // Before (C99): `notification` and any key of `gcm.` were refused.
    const { sends } = stub(t, () => named());
    const data = { notification: '1', 'gcm.a': '2', gcm: '3', to: '4' };
    const receipt = await transport().send(push({ data }));
    assert.strictEqual(receipt.successful, true);
    assert.deepStrictEqual(JSON.parse(sends()[0].body).message.data, data);
  });

  it('should make a token refused with a 401 anew and send the push once more', async (t) => {
    // Before: the token was dropped, but the push that met the 401 failed, so a
    // token revoked or rotated cost a send.
    const { tokens, sends } = stub(t, (_request, index) =>
      index === 1 ? json({ error: { code: 401, status: 'UNAUTHENTICATED' } }, 401) : named(),
    );
    const receipt = await transport({ retries: 1 }).send(push());
    assert.strictEqual(receipt.successful, true);
    assert.strictEqual(tokens.length, 2, 'a new token for the second attempt');
    const sent = sends();
    assert.strictEqual(sent.length, 2);
    assert.notStrictEqual(
      sent[0].headers.get('authorization'),
      sent[1].headers.get('authorization'),
    );
    // A second 401 in a row is the credentials' own: not sent a third time.
    const refused = stub(t, (request) =>
      request.url === SEND_URL ? json({ error: { code: 401 } }, 401) : named(),
    );
    const twice = await transport({ retries: 3 }).send(push());
    assert.strictEqual(twice.errors[0].category, 'auth');
    assert.strictEqual(refused.sends().length, 2);
  });
});
