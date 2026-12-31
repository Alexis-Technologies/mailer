// Not ported: the live runs of ./fcm: a Firebase project a person makes, whose
// key is all they give, and the rest found by the run: a web app of the
// project, and a Chrome of this machine registered with it, as the SDK of
// Firebase registers a browser, which gives back what it decrypted.
const assert = require('node:assert/strict');
const { generateKeyPairSync, randomBytes, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createChannelMessage } = require('../../../src/channels/index.js');
const { FcmTransport } = require('../../../src/fcm/index.js');
const { createGoogleAuth } = require('../../../src/internal/google-auth.js');
const { openChrome } = require('./browsers.js');
const { PICTURE_URL, waitFor } = require('./capture.js');
const { ORIGIN, receivePush, settle, withPage } = require('./webpush-page.js');

const env = process.env;
const LINK = 'https://mailerat.vercel.app/';
const LABEL = '[E2E] FCM:';
const APP_NAME = 'mailer-e2e';
const TOPIC = 'mailer-e2e';
// The most a push carries, its keys and values, and the most JSON of one a
// browser takes, less what FCM adds to it.
const MAX_PAYLOAD_BYTES = 4096;
const MAX_BROWSER_BYTES = 3970;
const DOWNLOAD_MILLISECONDS = 1_800_000;
const ATTEMPTS = 30;
const ATTEMPT_MILLISECONDS = 3000;
// The key every project sends with until it has one of its own, public: the
// SDK of Firebase subscribes a browser with it.
const SENDER_KEY =
  'BDOU99-h67HcA6JeFXHbSNMu7e2yNNu3RzoMj8TM4W88jITfq7ZmPvIM1Iv-4_l2LxQcYwhqby2xGpWwzjfAnG4';

const configOf = () => ({ serviceAccount: JSON.parse(env.FCM_SERVICE_ACCOUNT) });
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const callGoogle = async (method, url, headers, body) => {
  const response = await fetch(url, {
    method,
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const json = await response.json().catch(() => undefined);
  if (response.ok) return json ?? {};
  const told = json?.error?.message ?? json?.error ?? `HTTP ${response.status}`;
  throw new Error(`${new URL(url).hostname}: ${told}`);
};

// Google refuses the key of a new project for a minute or so, at one service
// after another.
const persist = async (step) => {
  for (let i = 1; ; i++) {
    try {
      return await step();
    } catch (error) {
      if (i === ATTEMPTS) throw error;
      await pause(ATTEMPT_MILLISECONDS);
    }
  }
};

// The headers of a call as the service account of the project.
const accountHeaders = async () => {
  const { serviceAccount } = configOf();
  const scopes = ['firebase', 'firebase.messaging'];
  const auth = createGoogleAuth({
    serviceAccount,
    scopes: scopes.map((scope) => `https://www.googleapis.com/auth/${scope}`),
  });
  return { Authorization: `Bearer ${await auth.token()}` };
};

// The configuration of the web app of the runs, made by the first of them.
const webAppOf = async (headers) => {
  const api = 'https://firebase.googleapis.com/v1beta1';
  const { project_id: projectId } = configOf().serviceAccount;
  const place = `${api}/projects/${projectId}/webApps`;
  const { apps = [] } = await callGoogle('GET', `${place}?pageSize=100`, headers);
  let app = apps.find(({ displayName }) => displayName === APP_NAME);
  if (app === undefined) {
    let operation = await callGoogle('POST', place, headers, { displayName: APP_NAME });
    for (let i = 0; i < ATTEMPTS && !operation.done; i++) {
      await pause(ATTEMPT_MILLISECONDS);
      operation = await callGoogle('GET', `${api}/${operation.name}`, headers);
    }
    app = operation.response;
    if (app === undefined) throw new Error('Firebase made no web app of the project.');
  }
  return callGoogle('GET', `${place}/${app.appId}/config`, headers);
};

// Registers a subscription of a browser with FCM, as an installation of the
// app: by a token, or by the id of the installation, as the SDK does since it
// names its version. A subscription has one registration, its last.
const register = async ({ apiKey, appId, projectId }, { endpoint, keys }, isById = false) => {
  const key = { 'x-goog-api-key': apiKey };
  // The first four bits of an installation id are 0111.
  const bytes = randomBytes(17);
  bytes[0] = 0b01110000 + (bytes[0] % 0b00010000);
  const installation = await callGoogle(
    'POST',
    `https://firebaseinstallations.googleapis.com/v1/projects/${projectId}/installations`,
    key,
    {
      fid: bytes.toString('base64url').slice(0, 22),
      authVersion: 'FIS_v2',
      appId,
      sdkVersion: 'w:0.6.25',
    },
  );
  const headers = {
    ...key,
    'x-goog-firebase-installations-auth': `FIS ${installation.authToken.token}`,
  };
  const place = `https://fcmregistrations.googleapis.com/v1/projects/${projectId}/registrations`;
  const web = { origin: 'localhost', endpoint, ...keys };
  const version = isById ? { fcm_sdk_version: '0.12.30' } : {};
  const { token } = await callGoogle('POST', place, headers, { ...version, web });
  const drop = () => callGoogle('DELETE', `${place}/${token}`, headers);
  return { token, fid: installation.fid, drop };
};

// Subscribes to the topic, in the way open to the account a project comes with.
const subscribeToTopic = async (token) => {
  const headers = await accountHeaders();
  const { results } = await callGoogle(
    'POST',
    'https://iid.googleapis.com/iid/v1:batchAdd',
    { ...headers, access_token_auth: 'true' },
    { to: `/topics/${TOPIC}`, registration_tokens: [token] },
  );
  if (results?.[0]?.error) throw new Error(`The topic: ${results[0].error}`);
};

// The Chrome of one run, registered by a token and by an installation id, and
// once more with a token dropped before the tests.
const session = async () => {
  let chrome;
  try {
    let subscribed;
    let installed;
    const onSubscription = (body) => {
      subscribed = JSON.parse(body);
    };
    const app = await persist(async () => webAppOf(await accountHeaders()));
    await withPage({ publicKey: SENDER_KEY, onSubscription }, async () => {
      chrome = await openChrome(ORIGIN);
      const said = await chrome.evaluate('press()');
      if (!said.startsWith('Done')) throw new Error(`Chrome: ${said}`);
      const another = "subscribe('/installation/').then((made) => JSON.stringify(made))";
      installed = JSON.parse(await chrome.evaluate(another));
    });
    const own = await register(app, subscribed.subscription);
    const byId = await register(app, installed, true);
    const gone = await register(app, subscribed.gone);
    await gone.drop();
    await persist(() => subscribeToTopic(own.token));
    await settle();
    const variables = { FCM_TOKEN: own.token, FCM_INSTALLATION: byId.fid, FCM_GONE: gone.token };
    return { variables, close: chrome.close };
  } catch (error) {
    await chrome?.close();
    throw error;
  }
};

const KEY_FILE = /-firebase-adminsdk-.*\.json$/;

// Waits for the key a person makes in the console. One that was there before is
// left alone: it may be of a project that is not for tests.
const discover = async (say) => {
  if (env.FCM_SERVICE_ACCOUNT) return {};
  const folder = path.join(os.homedir(), 'Downloads');
  const keysOf = () => fs.readdirSync(folder).filter((name) => KEY_FILE.test(name));
  const before = new Set(keysOf());
  say(`Waiting for a new key in ${folder}…`);
  const look = async () => {
    const name = keysOf().find((found) => !before.has(found));
    if (name === undefined) return undefined;
    try {
      return { name, account: JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')) };
    } catch {
      // Not written whole yet.
      return undefined;
    }
  };
  const { name, account } = await waitFor(look, 'No key came.', DOWNLOAD_MILLISECONDS);
  say(`The key of the project ${account.project_id}, kept in .env.e2e: ${name} may be deleted.`);
  return { FCM_SERVICE_ACCOUNT: JSON.stringify(account) };
};

const messageOf = (fields) =>
  createChannelMessage({
    channel: 'push',
    to: { token: env.FCM_TOKEN },
    title: '@alexify/mailer',
    ...fields,
  });
const send = (message, config = configOf()) => new FcmTransport(config).send(message);

// What Chrome decrypted of a push, found by the mark of its data.
const received = async (fields) => {
  const mark = randomUUID();
  const message = messageOf({ ...fields, data: { ...fields.data, mark } });
  let receipt;
  const text = await receivePush(
    mark,
    async () => {
      receipt = await send(message);
      assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
      assert.equal(receipt.state, 'sent');
    },
    'Chrome showed no such push.',
  );
  const push = JSON.parse(text);
  delete push.data.mark;
  return { push, receipt };
};

const refusalOf = async (fields, config) => {
  const receipt = await send(messageOf(fields), config);
  assert.equal(receipt.successful, false);
  const told = receipt.errorMessages.join(', ');
  assert.equal(receipt.retryable, false, told);
  return { ...receipt.errors[0], told };
};

const CASES = [
  {
    title: 'should reach the browser as it was sent',
    run: async () => {
      const text = `${LABEL} Рахунок №42 <b>&</b> 🎉`;
      const { push } = await received({
        text,
        data: { order: '42' },
        media: [{ url: PICTURE_URL, contentType: 'image/png' }],
        payload: { webpush: { fcm_options: { link: LINK } } },
      });
      assert.deepEqual(push.notification, {
        title: '@alexify/mailer',
        body: text,
        image: PICTURE_URL,
        // What the link of the payload comes as.
        click_action: LINK,
      });
      assert.deepEqual(push.data, { order: '42' });
    },
  },
  {
    title: 'should reach the browser as data alone',
    run: async () => {
      const { push } = await received({
        title: undefined,
        priority: 'high',
        data: { order: '42' },
      });
      assert.equal(push.notification, undefined);
      assert.deepEqual(push.data, { order: '42' });
    },
  },
  {
    title: 'should reach the browser at the largest it takes',
    run: async () => {
      const notification = { title: '@alexify/mailer', body: '' };
      const empty = JSON.stringify({ notification, data: { mark: randomUUID() } });
      const text = 'x'.repeat(MAX_BROWSER_BYTES - Buffer.byteLength(empty));
      const { push } = await received({ text });
      assert.equal(push.notification.body.length, text.length);
    },
  },
  {
    title: 'should take the largest push the transport lets go, its values full of quotes',
    run: async () => {
      const data = { quotes: '"'.repeat(MAX_PAYLOAD_BYTES - 'quotes'.length) };
      const to = { topic: `${TOPIC}-of-nobody` };
      const receipt = await send(messageOf({ to, title: undefined, data }));
      assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
    },
  },
  {
    title: 'should reach the browser with keys of data that look like those of FCM',
    run: async () => {
      const data = { notification: '1', 'gcm.a': '2', gcm: '3', to: '4' };
      const { push } = await received({ title: undefined, data });
      assert.deepEqual(push.data, data);
    },
  },
  {
    title: 'should reach the browser with an expiry, a priority and options of each platform',
    run: async () => {
      const text = `${LABEL} urgent, for a minute.`;
      const { push } = await received({
        text,
        priority: 'high',
        expiresAt: new Date(Date.now() + 60_000),
        payload: {
          android: {
            collapse_key: 'mailer',
            notification: { channel_id: 'orders', color: '#0D6B63' },
          },
          apns: { payload: { aps: { sound: 'default', 'mutable-content': 1 } } },
          webpush: { notification: { requireInteraction: false, icon: PICTURE_URL } },
          fcm_options: { analytics_label: 'mailer-e2e' },
        },
      });
      assert.equal(push.notification.body, text);
      assert.equal(push.notification.icon, PICTURE_URL);
    },
  },
  {
    title: 'should reach the browser by its Firebase installation id',
    run: async () => {
      const text = `${LABEL} by the installation id.`;
      const { push } = await received({ to: { token: env.FCM_INSTALLATION }, text });
      assert.equal(push.notification.body, text);
    },
  },
  {
    title: 'should reach the browser through a topic',
    run: async () => {
      const text = `${LABEL} through a topic.`;
      const { push } = await received({ to: { topic: TOPIC }, text });
      assert.equal(push.notification.body, text);
    },
  },
  {
    title: 'should tell a registration that was dropped as unregistered',
    run: async () => {
      const { category, told } = await refusalOf({ to: { token: env.FCM_GONE }, text: LABEL });
      assert.equal(category, 'unregistered', told);
    },
  },
  {
    title: 'should tell a token that is none as unregistered',
    run: async () => {
      const { category, told } = await refusalOf({ to: { token: 'no-token' }, text: LABEL });
      assert.equal(category, 'unregistered', told);
    },
  },
  {
    title: 'should tell an option FCM does not know as a message to correct',
    run: async () => {
      const { category, told } = await refusalOf({ text: LABEL, payload: { android: { no: 1 } } });
      assert.equal(category, 'validation', told);
    },
  },
  {
    title: 'should tell a project that is not of the account as an auth failure',
    run: async () => {
      const config = { ...configOf(), projectId: 'mailer-e2e-of-nobody' };
      const { category, told } = await refusalOf({ text: LABEL }, config);
      assert.equal(category, 'auth', told);
    },
  },
];

const FCM_ROUTES = [
  {
    id: 'fcm',
    name: 'FCM',
    subpath: 'fcm',
    channel: 'push',
    Transport: FcmTransport,
    needs: ['FCM_SERVICE_ACCOUNT', 'FCM_TOKEN', 'FCM_INSTALLATION', 'FCM_GONE'],
    found: ['FCM_SERVICE_ACCOUNT', 'FCM_TOKEN', 'FCM_INSTALLATION', 'FCM_GONE'],
    discover,
    session,
    config: configOf,
    // The account of the project with a key Google never issued.
    refused: () => ({
      serviceAccount: {
        ...configOf().serviceAccount,
        private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
          type: 'pkcs8',
          format: 'pem',
        }),
      },
    }),
    message: ({ text, media }) => messageOf({ text, media: media?.slice(0, 1) }),
    // A token of nobody, as long as one of FCM.
    invalid: ({ text }) =>
      messageOf({ to: { token: `${env.FCM_TOKEN.slice(0, -20)}${'A'.repeat(20)}` }, text }),
    cases: CASES,
  },
];

module.exports = { FCM_ROUTES };
