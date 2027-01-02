// Not ported: the live runs of ./apns, to an app of this Mac
// (push-receiver.js), which tells what it was given: an answer of APNs says
// that it took a push, not that it came. A person makes the key and the profile
// of the app in the developer account of Apple; the run takes them from the
// folder of the browser.
const assert = require('node:assert/strict');
const { createPrivateKey, generateKeyPairSync, randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { createChannelMessage } = require('../../../src/channels/index.js');
const { ApnsTransport } = require('../../../src/apns/index.js');
const { waitFor } = require('./capture.js');
const { waitForDownload } = require('./downloads.js');
const receiver = require('./push-receiver.js');

const env = process.env;
const LABEL = '[E2E] APNs:';
const TOPIC = 'com.alexify.mailer.e2e';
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
    async () => receiver.readInbox(env.APNS_INBOX).find(({ push }) => push.mark === mark),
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
    title: 'should reach the app with data alone, in the background',
    run: async () => {
      const mark = randomUUID();
      assertSent(await send({ data: { mark, sync: 'orders' } }));
      const { push } = await received(mark);
      assert.equal(push.aps['content-available'], 1);
      assert.equal(push.sync, 'orders');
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
    title: 'should tell a topic that is not of the team as a configuration',
    run: async () => {
      const receipt = await send({ text: `${LABEL} refused.` }, { topic: 'com.example.none' });
      assertRefused(receipt, 'configuration', 'apns.TopicDisallowed');
    },
  },
];

const isMissing = (name) => !env[name];
const KEPT = ['APNS_KEY_ID', 'APNS_PRIVATE_KEY', 'APNS_TEAM_ID', 'APNS_TOPIC'];

// What a person makes in the developer account, each downloaded once.
const discover = async (say) => {
  if (!KEPT.some(isMissing)) return {};
  say(`In developer.apple.com/account, Certificates, Identifiers & Profiles:
  1. Keys, +: Apple Push Notifications service (APNs), for the sandbox. Download it.
  2. Certificates, +: Apple Development, of the request
     ${receiver.requestCertificate()}. Download it.
  3. Identifiers, +: an App ID, explicit, ${TOPIC}, with Push Notifications.
  4. Devices, +: macOS, ${receiver.deviceId()}.
  5. Profiles, +: macOS App Development, of the three above. Download it.
Waiting for the three files in the folder of downloads…`);
  const [key, certificate, profile] = await Promise.all([
    waitForDownload(
      /^AuthKey_[A-Z0-9]{10}.*\.p8$/,
      (file) => {
        const der = createPrivateKey(fs.readFileSync(file)).export({
          format: 'der',
          type: 'pkcs8',
        });
        return der.toString('base64');
      },
      'No key came.',
    ),
    waitForDownload(/\.cer$/, (file) => file, 'No certificate came.'),
    waitForDownload(
      /\.provisionprofile$/,
      (file) => {
        receiver.readProfile(file);
        return file;
      },
      'No profile came.',
    ),
  ]);
  const { teamId, topic } = await receiver.buildReceiver(certificate.value, profile.value);
  say(`Built the app ${topic}. ${key.name} is kept in .env.e2e, and may be deleted.`);
  return {
    APNS_KEY_ID: path.basename(key.name).slice('AuthKey_'.length, 'AuthKey_'.length + 10),
    APNS_PRIVATE_KEY: key.value,
    APNS_TEAM_ID: teamId,
    APNS_TOPIC: topic,
  };
};

const session = async () => {
  const { token, inbox, close } = await receiver.openReceiver();
  return { variables: { APNS_DEVICE_TOKEN: token, APNS_INBOX: inbox }, close };
};

const APNS_ROUTES = [
  {
    id: 'apns',
    name: 'APNs',
    subpath: 'apns',
    channel: 'push',
    Transport: ApnsTransport,
    needs: [...KEPT, 'APNS_DEVICE_TOKEN', 'APNS_INBOX'],
    found: [...KEPT, 'APNS_DEVICE_TOKEN', 'APNS_INBOX'],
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
