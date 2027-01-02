// Not ported: the live runs of ./apns, to an app in a simulator of Xcode
// (push-receiver.js), which tells what it was given: an answer of APNs says that
// it took a push, not that it came. A person makes the App ID and the key in the
// developer account of Apple; the run takes the key from the folder of the
// browser.
const assert = require('node:assert/strict');
const { createPrivateKey, generateKeyPairSync, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const { createChannelMessage } = require('../../../src/channels/index.js');
const { ApnsTransport } = require('../../../src/apns/index.js');
const { waitFor } = require('./capture.js');
const { FOLDER, waitForDownload } = require('./downloads.js');
const { openReceiver, readArrivals, readInbox } = require('./push-receiver.js');

const env = process.env;
const LABEL = '[E2E] APNs:';
// Within the minute a test has.
const DELIVERY_MILLISECONDS = 30_000;
const MAX_PAYLOAD_BYTES = 4096;
const TWO_HOURS = 2 * 60 * 60_000;
// A token of the right shape that is of no device.
const NO_TOKEN = '0'.repeat(64);

const keyOf = () =>
  createPrivateKey({
    key: Buffer.from(env.APNS_PRIVATE_KEY, 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
const configOf = () => ({
  teamId: env.APNS_TEAM_ID,
  keyId: env.APNS_KEY_ID,
  privateKey: keyOf(),
  topic: env.APNS_TOPIC,
  environment: 'sandbox',
});
const messageOf = (fields, token = env.APNS_DEVICE_TOKEN) =>
  createChannelMessage({ channel: 'push', to: { token }, ...fields });

const withTransport = async (config, use) => {
  const transport = new ApnsTransport({ ...configOf(), ...config });
  try {
    return await use(transport);
  } finally {
    await transport[Symbol.asyncDispose]();
  }
};
const send = (fields, config) =>
  withTransport(config, (transport) => transport.send(messageOf(fields)));

const assertSent = (receipt) =>
  assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));

const assertRefused = (receipt, category, code) => {
  const told = receipt.errorMessages?.join(', ') ?? 'sent';
  assert.equal(receipt.successful, false, told);
  assert.equal(receipt.errors[0].code, code, told);
  assert.equal(receipt.errors[0].category, category, told);
  assert.equal(receipt.retryable, false, told);
};

// The push of a run the app was given, once it came.
const received = (mark) =>
  waitFor(
    async () => readInbox(env.APNS_INBOX).find(({ push }) => push.mark === mark),
    'The push did not come to the app.',
    DELIVERY_MILLISECONDS,
  );

const APNS_CASES = [
  {
    title: 'should reach the app with its title, text, data and the fields of aps',
    run: async () => {
      const mark = randomUUID();
      const text = `${LABEL} ваш код 482913, діє 10 хв. Ґ є ї 🎉`;
      const receipt = await send({
        title: 'Код входу',
        text,
        data: { mark, orderId: 'A-1' },
        priority: 'high',
        idempotencyKey: mark,
        expiresAt: new Date(Date.now() + 10 * 60_000),
        payload: {
          headers: { 'apns-collapse-id': 'mailer-e2e' },
          payload: { aps: { badge: 3, sound: 'default', 'thread-id': 'mailer-e2e' } },
        },
      });
      assertSent(receipt);
      assert.equal(receipt.messageId.toLowerCase(), mark);
      const { push } = await received(mark);
      assert.deepEqual(push.aps, {
        alert: { title: 'Код входу', body: text },
        badge: 3,
        sound: 'default',
        'thread-id': 'mailer-e2e',
      });
      assert.equal(push.orderId, 'A-1');
    },
  },
  {
    title: 'should reach the device with data alone, as a background push',
    run: async () => {
      const since = Date.now();
      assertSent(await send({ data: { sync: 'orders' } }));
      const look = async () => {
        const lines = await readArrivals(env.APNS_SIMULATOR, env.APNS_TOPIC, since);
        return lines.find((line) => line.includes('hasContentAvailable: 1'));
      };
      const arrival = await waitFor(look, 'The push did not come.', DELIVERY_MILLISECONDS);
      assert.match(arrival, /hasAlertContent: 0.*pushType: Background/);
    },
  },
  {
    title: 'should reach the app with the 4096 bytes a push may hold',
    run: async () => {
      const mark = randomUUID();
      const sizeOf = (text) => JSON.stringify({ aps: { alert: { body: text } }, mark }).length;
      const text = 'x'.repeat(MAX_PAYLOAD_BYTES - sizeOf(''));
      assertSent(await send({ text, data: { mark } }));
      assert.equal((await received(mark)).push.aps.alert.body.length, text.length);
    },
  },
  {
    title: 'should send a push again with a new token when APNs says the one it had expired',
    run: async () => {
      const mark = randomUUID();
      // The clock of the first token is two hours behind.
      let isBehind = true;
      const now = () => {
        if (!isBehind) return Date.now();
        isBehind = false;
        return Date.now() - TWO_HOURS;
      };
      assertSent(await send({ text: `${LABEL} a new token.`, data: { mark } }, { now }));
      await received(mark);
    },
  },
  {
    title: 'should tell a key of the sandbox as a configuration of production',
    run: async () => {
      const receipt = await send({ text: `${LABEL} refused.` }, { environment: 'production' });
      assertRefused(receipt, 'configuration', 'apns.BadEnvironmentKeyInToken');
    },
  },
  {
    title: 'should tell a topic that is not of the team as a configuration',
    run: async () => {
      const receipt = await send({ text: `${LABEL} refused.` }, { topic: 'com.example.none' });
      assertRefused(receipt, 'configuration', 'apns.TopicDisallowed');
    },
  },
];

const isMissing = (name) => !env[name];
const KEY = ['APNS_KEY_ID', 'APNS_PRIVATE_KEY'];
const SESSION = ['APNS_DEVICE_TOKEN', 'APNS_INBOX', 'APNS_SIMULATOR'];
const KEY_FILE = /^AuthKey_[A-Z0-9]{10}.*\.p8$/;
const readKey = (file) =>
  createPrivateKey(fs.readFileSync(file))
    .export({ format: 'der', type: 'pkcs8' })
    .toString('base64');

// The key a person makes in the developer account, downloaded once.
const discover = async (say) => {
  if (!KEY.some(isMissing)) return {};
  say(`In developer.apple.com/account, Keys, +: Apple Push Notifications service (APNs),
for the sandbox and ${env.APNS_TOPIC} alone. Waiting for it in ${FOLDER}…`);
  const { name, value } = await waitForDownload(KEY_FILE, readKey, 'No key came.');
  say(`The key is kept in .env.e2e: ${name} may be deleted.`);
  const id = name.slice('AuthKey_'.length, 'AuthKey_'.length + 10);
  return { APNS_KEY_ID: id, APNS_PRIVATE_KEY: value };
};

const session = async () => {
  const identity = { teamId: env.APNS_TEAM_ID, topic: env.APNS_TOPIC };
  const { token, inbox, close, simulator } = await openReceiver(identity);
  const variables = { APNS_DEVICE_TOKEN: token, APNS_INBOX: inbox, APNS_SIMULATOR: simulator };
  return { variables, close };
};

const APNS_ROUTES = [
  {
    id: 'apns',
    name: 'APNs',
    subpath: 'apns',
    channel: 'push',
    Transport: ApnsTransport,
    needs: ['APNS_TEAM_ID', 'APNS_TOPIC', ...KEY, ...SESSION],
    help: {
      APNS_TEAM_ID: 'the ten characters beside the name of the team in the account',
      APNS_TOPIC: 'an App ID with Push Notifications, in Identifiers, as com.example.app',
    },
    found: [...KEY, ...SESSION],
    discover,
    session,
    config: configOf,
    // The team and the key with a key Apple never issued.
    refused: () => ({
      ...configOf(),
      privateKey: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey,
    }),
    message: ({ text }) => messageOf({ title: '@alexify/mailer', text }),
    invalid: ({ text }) => messageOf({ text }, NO_TOKEN),
    cases: APNS_CASES,
  },
];

module.exports = { APNS_ROUTES };
