// Not ported: tests of ./google-chat against a stubbed fetch, the cases of
// thinwrap's spec of its Google Chat connector (the body of a webhook, its
// thread, the categories of its errors) rewritten for this transport, and
// those of the Chat app, its request id and the mentions.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { generateKeyPairSync } = require('node:crypto');
const { createChannelMessage } = require('../../src/channels/index.js');
const { GoogleChatTransport } = require('../../src/google-chat/index.js');
const { json, stubFetch } = require('../helpers/providers/fetch.js');

const WEBHOOK =
  'https://chat.googleapis.com/v1/spaces/AAAA/messages?key=ChatWebhookKey&token=ChatWebhookToken';
const ACCOUNT = {
  type: 'service_account',
  client_email: 'chat-app@app-1.iam.gserviceaccount.com',
  private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  }),
};
const transport = (config = {}) =>
  new GoogleChatTransport({
    webhookUrl: WEBHOOK,
    retries: 0,
    generateId: () => '8f2b1c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
    ...config,
  });
const chat = (fields = {}) =>
  createChannelMessage({ channel: 'google-chat', text: 'Deployed *v1.2.3*', ...fields });
// The answers of Chat, the token endpoint of Google answered apart.
const stub = (t, answer) => {
  const posts = [];
  stubFetch(t, (request) => {
    if (request.url.startsWith('https://oauth2.googleapis.com/')) {
      return json({ access_token: 'ya29.chat-token', expires_in: 3600 });
    }
    posts.push(request);
    return answer(request, posts.length - 1);
  });
  return posts;
};
const created = (name = 'spaces/AAAA/messages/BBBB.BBBB') =>
  json({ name, thread: { name: 'spaces/AAAA/threads/CCCC' } });
const status = (code, name) =>
  json({ error: { code, message: `${name} message`, status: name } }, code);

describe('Google Chat', () => {
  it('should send a message to the webhook as its text, the name of the message its id', async (t) => {
    const posts = stub(t, () => created());
    const receipt = await transport().send(chat());
    assert.strictEqual(posts[0].url, WEBHOOK);
    assert.strictEqual(posts[0].headers.get('authorization'), null);
    assert.strictEqual(posts[0].redirect, 'manual');
    assert.deepStrictEqual(posts[0].json, { text: 'Deployed *v1.2.3*' });
    assert.deepStrictEqual(receipt, {
      successful: true,
      messageId: 'spaces/AAAA/messages/BBBB.BBBB',
      provider: 'google-chat',
      channel: 'google-chat',
      state: 'sent',
    });
    await transport().send(chat({ thread: 'deploy-42' }));
    assert.strictEqual(
      posts[1].url,
      `${WEBHOOK}&messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD`,
    );
    assert.deepStrictEqual(posts[1].json.thread, { threadKey: 'deploy-42' });
  });

  it('should make a picture and links a card, the payload over them', async (t) => {
    const posts = stub(t, () => created());
    await transport().send(
      chat({
        media: [{ url: 'https://example.com/chart.png', caption: 'Errors' }],
        buttons: [{ type: 'url', text: 'Open', url: 'https://example.com/run/1' }],
        payload: { fallbackText: 'Deployed' },
      }),
    );
    assert.deepStrictEqual(posts[0].json, {
      text: 'Deployed *v1.2.3*',
      cardsV2: [
        {
          cardId: 'message',
          card: {
            sections: [
              {
                widgets: [
                  { image: { imageUrl: 'https://example.com/chart.png', altText: 'Errors' } },
                  {
                    buttonList: {
                      buttons: [
                        {
                          text: 'Open',
                          onClick: { openLink: { url: 'https://example.com/run/1' } },
                        },
                      ],
                    },
                  },
                ],
              },
            ],
          },
        },
      ],
      fallbackText: 'Deployed',
    });
  });

  it('should notify only the mentions a message names', async (t) => {
    const posts = stub(t, () => created());
    const text = 'Hi <users/all> and <users/123> and <users/456>';
    await transport().send(chat({ text }));
    assert.strictEqual(posts[0].json.text, 'Hi <​users/all> and <​users/123> and <​users/456>');
    await transport().send(chat({ text, mentions: { everyone: true, users: ['123'] } }));
    assert.strictEqual(posts[1].json.text, 'Hi <users/all> and <users/123> and <​users/456>');
  });

  it('should keep the lines of a text Chat may read as Markdown', async (t) => {
    const posts = stub(t, () => created());
    const text = 'Disk full\nhost: db-1\n\nCheck it';
    const kept = 'Disk full  \nhost: db-1\n\nCheck it';
    const markdown = { markupSyntax: 'MARKUP_SYNTAX_MARKDOWN' };
    const own = { markupSyntax: 'MARKUP_SYNTAX_CHAT' };
    const cases = [
      [{ text }, text],
      [{ text, payload: markdown }, kept],
      [{ text, to: 'spaces/AAAA' }, kept],
      [{ text, to: 'spaces/AAAA', payload: markdown }, kept],
      [{ text, to: 'spaces/AAAA', payload: own }, text],
    ];
    for (const [fields, expected] of cases) {
      await transport({ serviceAccount: ACCOUNT }).send(chat(fields));
      assert.strictEqual(posts.at(-1).json.text, expected);
    }
  });

  it('should notify only the mentions a message names in Markdown', async (t) => {
    const posts = stub(t, () => created());
    const all = '<chat-user data-user="users/all">';
    const one = '<chat-user data-user="users/123">';
    const email = '<chat-user data-email="ann@example.com">';
    const mentions = { everyone: true, users: ['123', 'ann@example.com'] };
    const broken = (text) => text.replaceAll('<chat', '<​chat').replaceAll('<CHAT', '<​CHAT');
    // Whom a tag names in another way is not told, so it is broken whoever is allowed.
    const hidden = [
      `<chat-user ${all}`,
      '<CHAT-USER title="x" data-user="users/all">',
      '<chat-user\ndata-user=users/all>',
      '<chat-user data-user="users&#47;all">',
      '<chat-user data-user="users/123" data-user="users/all">',
      '<chat-user data-user="users/123"',
    ];
    const cases = [
      [`${all} ${one} ${email}`, undefined, broken(`${all} ${one} ${email}`)],
      [`${all} ${one} ${email}`, mentions, `${all} ${one} ${email}`],
      [`${all} ${one}`, { users: ['123'] }, `${broken(all)} ${one}`],
      ...hidden.map((text) => [text, { users: ['123'] }, broken(text)]),
    ];
    for (const [text, allowed, expected] of cases) {
      await transport().send(chat({ text, mentions: allowed }));
      assert.strictEqual(posts.at(-1).json.text, expected);
    }
  });

  it('should send a message to a space through the app, under its request id', async (t) => {
    const posts = stub(t, (_request, index) => {
      if (index === 0) {
        throw new TypeError('fetch failed', {
          cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
        });
      }
      return created();
    });
    const app = transport({ webhookUrl: undefined, serviceAccount: ACCOUNT, retries: 1 });
    const receipt = await app.send(chat({ to: 'spaces/AAAA', idempotencyKey: 'deploy-42' }));
    assert.strictEqual(receipt.successful, true);
    assert.strictEqual(posts.length, 2, 'a lost answer sent again, the same');
    assert.strictEqual(posts[0].url, posts[1].url);
    const url = new URL(posts[0].url);
    assert.strictEqual(
      url.origin + url.pathname,
      'https://chat.googleapis.com/v1/spaces/AAAA/messages',
    );
    assert.match(url.searchParams.get('requestId'), /^[0-9a-f]{8}-[0-9a-f]{4}-4/);
    assert.strictEqual(posts[0].headers.get('authorization'), 'Bearer ya29.chat-token');
    await app.send(chat({ to: 'spaces/AAAA' }));
    assert.strictEqual(
      new URL(posts[2].url).searchParams.get('requestId'),
      '8f2b1c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d',
    );
  });

  it('should tell its logger of a token Google did not give anew, and no one with logger: false', async (t) => {
    const warned = [];
    t.mock.method(process, 'emitWarning', (_text, options) => warned.push(options?.code));
    t.mock.method(console, 'warn', (...args) => warned.push(args));
    let tokens = 0;
    stubFetch(t, (request) => {
      if (!request.url.startsWith('https://oauth2.googleapis.com/')) return created();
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
      let time = 0;
      const sender = transport({
        webhookUrl: undefined,
        serviceAccount: ACCOUNT,
        ...config,
        now: () => time,
      });
      await sender.send(chat({ to: 'spaces/AAAA' }));
      time = 57 * 60_000;
      receipts.push(await sender.send(chat({ to: 'spaces/AAAA' })));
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

  it('should send again under its requestId on a 5xx of the app, then be of unknown delivery', async (t) => {
    // Before (C20): a 5xx of the app was a retryable failure once retries were
    // spent, which a caller sent again under a new requestId: twice.
    const posts = stub(t, () => status(500, 'INTERNAL'));
    const receipt = await transport({
      webhookUrl: undefined,
      serviceAccount: ACCOUNT,
      retries: 1,
    }).send(chat({ to: 'spaces/AAAA' }));
    assert.strictEqual(posts.length, 2);
    assert.strictEqual(posts[0].url, posts[1].url);
    assert.strictEqual(receipt.deliveryUnknown, true);
    assert.strictEqual(receipt.retryable, false);
  });

  it('should classify a refusal by its status, the webhook as its credential', async (t) => {
    const cases = [
      [status(404, 'NOT_FOUND'), {}, 'auth'],
      [status(403, 'PERMISSION_DENIED'), {}, 'auth'],
      [status(400, 'INVALID_ARGUMENT'), {}, 'validation'],
      [status(429, 'RESOURCE_EXHAUSTED'), {}, 'rate-limit'],
      [status(404, 'NOT_FOUND'), { app: true }, 'invalid-recipient'],
      // A space that is none, or without the app, on 2026-12-31; and a token of
      // another scope.
      [status(403, 'PERMISSION_DENIED'), { app: true }, 'invalid-recipient'],
      [
        json(
          {
            error: {
              code: 403,
              status: 'PERMISSION_DENIED',
              message: 'Request had insufficient authentication scopes.',
              details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT' }],
            },
          },
          403,
        ),
        { app: true },
        'configuration',
      ],
      [status(401, 'UNAUTHENTICATED'), { app: true }, 'auth'],
    ];
    for (const [response, { app }, category] of cases) {
      t.mock.restoreAll();
      stub(t, () => response.clone());
      const receipt = app
        ? await transport({ serviceAccount: ACCOUNT }).send(chat({ to: 'spaces/AAAA' }))
        : await transport().send(chat());
      assert.strictEqual(receipt.errors[0].category, category, `${category} ${app}`);
    }
    // What Chat answered on 2026-12-31 to a wrong token, and to a wrong key.
    const refusals = [
      {
        message:
          'Missing or malformed token in the request. The token can be obtained from incoming webhook configuration screen.',
      },
      {
        message: 'API key not valid. Please pass a valid API key.',
        details: [
          { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID' },
        ],
      },
    ];
    for (const refusal of refusals) {
      t.mock.restoreAll();
      stub(t, () => json({ error: { code: 400, status: 'INVALID_ARGUMENT', ...refusal } }, 400));
      const receipt = await transport().send(chat());
      assert.strictEqual(receipt.errors[0].category, 'auth', refusal.message);
      assert.strictEqual(receipt.retryable, false);
    }
    t.mock.restoreAll();
    const posts = stub(t, () => status(503, 'UNAVAILABLE'));
    const unknown = await transport({ retries: 3 }).send(chat());
    assert.strictEqual(unknown.deliveryUnknown, true, 'a webhook takes no key');
    assert.strictEqual(posts.length, 1);
    assert.ok(!JSON.stringify(unknown).includes('ChatWebhookToken'));
    t.mock.restoreAll();
    stub(t, () => json({}));
    assert.strictEqual((await transport().send(chat())).deliveryUnknown, true);
  });

  it('should fail what a message of Chat cannot be before any request', async (t) => {
    const posts = stub(t, () => created());
    const cases = [
      [
        chat({ buttons: [{ type: 'reply', text: 'Ack', id: 'ack' }] }),
        'unsupported',
        /opens a link/,
      ],
      [
        chat({ media: [{ url: 'https://example.com/a.pdf', contentType: 'application/pdf' }] }),
        'unsupported',
        /picture at its URL/,
      ],
      [
        chat({
          media: [{ url: 'https://example.com/a.png' }, { url: 'https://example.com/b.png' }],
        }),
        'unsupported',
        /one picture/,
      ],
      [chat({ text: 'x'.repeat(32_001) }), 'validation', /32000 bytes/],
      [chat({ to: 'spaces/AAAA' }), 'unsupported', /has no serviceAccount/],
      // Before (C19): the space went into the path as written, so a # or a ?
      // moved the requestId out of the query, and ../ the token to another
      // method of the API.
      [chat({ to: 'spaces/AAA#' }), 'validation', /a space: spaces\/ and its id/],
      [chat({ to: 'spaces/AAA/messages?x=' }), 'validation', /a space/],
      [chat({ to: 'spaces/AAA/../../v1/users' }), 'validation', /a space/],
      [createChannelMessage({ channel: 'slack', text: 'x' }), 'unsupported', /not of slack/],
    ];
    for (const [message, category, pattern] of cases) {
      const receipt = await transport().send(message);
      assert.strictEqual(receipt.errors[0].category, category, String(pattern));
      assert.match(receipt.errorMessages[0], pattern);
    }
    const noWebhook = await transport({ webhookUrl: undefined, serviceAccount: ACCOUNT }).send(
      chat(),
    );
    assert.match(noWebhook.errorMessages[0], /has no webhookUrl/);
    assert.strictEqual(posts.length, 0);
  });

  it('should check the options when made, never showing the secrets', () => {
    assert.throws(() => new GoogleChatTransport({}), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /needs webhookUrl, serviceAccount or both/,
    });
    assert.throws(() => transport({ webhookUrl: 'http://chat.example.com/x' }), TypeError);
    assert.throws(() => transport({ serviceAccount: 'json' }), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /parsed JSON/,
    });
    assert.throws(() => transport({ serviceAccount: { client_email: 'a@b' } }), TypeError);
    const shown = JSON.stringify(transport({ serviceAccount: ACCOUNT }));
    assert.ok(!shown.includes('ChatWebhookToken') && !shown.includes('PRIVATE KEY'));
  });

  it('should list a space of the app on verify, and verify nothing with a webhook alone', async (t) => {
    const posts = stub(t, () => json({ spaces: [] }));
    await transport().verify();
    assert.strictEqual(posts.length, 0);
    await transport({ serviceAccount: ACCOUNT }).verify();
    assert.strictEqual(posts[0].url, 'https://chat.googleapis.com/v1/spaces?pageSize=1');
    assert.strictEqual(posts[0].method, 'GET');
    t.mock.restoreAll();
    stub(t, () => status(403, 'PERMISSION_DENIED'));
    await assert.rejects(
      transport({ serviceAccount: ACCOUNT }).verify(),
      (error) => error.statusCode === 403,
    );
  });
});
