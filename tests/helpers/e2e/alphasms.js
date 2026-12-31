// Not ported: the live runs of ./alphasms, both exempt: SMS from a signature
// its moderators approved for a registered business, and Viber, which takes a
// contract. A new account is given five hryvnias, three SMS, so the route of
// SMS needs a little more. What became of a message is asked of the API by the
// id the transport gave it.
const assert = require('node:assert/strict');
const { randomInt } = require('node:crypto');
const { countSegments, createChannelMessage } = require('../../../src/channels/index.js');
const { AlphaSmsTransport } = require('../../../src/alphasms/index.js');
const { waitFor } = require('./capture.js');

const env = process.env;
const LINK = 'https://mailerat.vercel.app/';
// Within the minute a test has.
const DELIVERY_MILLISECONDS = 45_000;
const GOING = new Set(['ACCEPTED', 'QUEUED', 'ROUTING']);
const TAKEN = new Set([...GOING, 'DELIVERED', 'READ']);

const SMS = {
  channel: 'sms',
  label: '[E2E] AlphaSMS:',
  config: () => ({ apiKey: env.ALPHASMS_API_KEY, sender: env.ALPHASMS_SENDER }),
};
const VIBER = {
  channel: 'viber',
  label: '[E2E] AlphaSMS Viber:',
  config: () => ({ apiKey: env.ALPHASMS_API_KEY, viberSender: env.ALPHASMS_VIBER_SENDER }),
};

const messageOf = (way, fields) =>
  createChannelMessage({
    channel: way.channel,
    to: env.ALPHASMS_TO,
    expiresAt: new Date(Date.now() + 10 * 60_000),
    ...fields,
  });

// The status of a message once it is final, or as it is after the wait: an
// operator may take minutes to tell.
const statusOf = async (id) => {
  let last;
  const look = async () => {
    const response = await fetch('https://api.alphasms.ua/api/json.php', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auth: env.ALPHASMS_API_KEY, data: [{ type: 'status', id }] }),
    });
    const { data, error } = await response.json();
    last = data?.[0]?.data ?? { status: data?.[0]?.error ?? error };
    return GOING.has(last.status) ? undefined : last;
  };
  return waitFor(look, 'no status', DELIVERY_MILLISECONDS).catch(() => last);
};

// Sends a message, and tells the status the API gives it.
const taken = async (way, fields) => {
  const id = randomInt(1, 2 ** 47);
  const transport = new AlphaSmsTransport({ ...way.config(), generateId: () => id });
  const receipt = await transport.send(messageOf(way, fields));
  assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
  const status = await statusOf(id);
  const told = `${status.status} ${status.status_detail ?? ''}`;
  assert.ok(TAKEN.has(status.status), told);
  assert.equal(`${status.msg_id}`, receipt.messageId, told);
  return receipt;
};

const SMS_CASES = [
  {
    title: 'should send a text of Cyrillic in its parts, which the operator takes',
    run: async () => {
      const text = `${SMS.label} ваш код 482913, він діє десять хвилин. Нікому не кажіть. 🎉`;
      const receipt = await taken(SMS, { text });
      assert.equal(receipt.segments, countSegments(text).segments);
    },
  },
  {
    title: 'should tell a signature that is not of the account as a configuration',
    run: async () => {
      const message = messageOf(SMS, { from: 'NotMine', text: `${SMS.label} refused.` });
      const receipt = await new AlphaSmsTransport(SMS.config()).send(message);
      assert.equal(receipt.successful, false);
      const told = receipt.errorMessages.join(', ');
      assert.equal(receipt.errors[0].category, 'configuration', told);
      assert.equal(receipt.retryable, false, told);
    },
  },
];

const VIBER_CASES = [
  {
    title: 'should send a picture and a button beside a text of Cyrillic, which Viber takes',
    run: () =>
      taken(VIBER, {
        text: `${VIBER.label} *жирний*, _курсив_, 5 < 6 & "7", єҐ 🎉`,
        media: [{ url: `${LINK}logo.png`, contentType: 'image/png' }],
        buttons: [{ type: 'url', text: 'Відкрити', url: LINK }],
      }),
  },
];

const routeOf = (way, fields) => ({
  subpath: 'alphasms',
  channel: way.channel,
  Transport: AlphaSmsTransport,
  config: way.config,
  refused: () => ({ ...way.config(), apiKey: 'invalid' }),
  message: ({ text }) => messageOf(way, { text }),
  ...fields,
});

const KEY_HELP = 'the API key of the settings of the account';
const TO_HELP = 'your number, as +380671234567';

const ALPHASMS_ROUTES = [
  routeOf(SMS, {
    id: 'alphasms-sms',
    name: 'AlphaSMS',
    exempt:
      'as AlphaSMS approves a signature for a registered business, which its maintainer has not',
    needs: ['ALPHASMS_API_KEY', 'ALPHASMS_SENDER', 'ALPHASMS_TO'],
    help: {
      ALPHASMS_API_KEY: KEY_HELP,
      ALPHASMS_SENDER: 'a signature the screen Відправник shows as approved',
      ALPHASMS_TO: TO_HELP,
    },
    cases: SMS_CASES,
  }),
  routeOf(VIBER, {
    id: 'alphasms-viber',
    name: 'AlphaSMS Viber',
    exempt: 'as Viber of AlphaSMS takes a contract and 200 euros a month at least',
    needs: ['ALPHASMS_API_KEY', 'ALPHASMS_VIBER_SENDER', 'ALPHASMS_TO'],
    help: {
      ALPHASMS_API_KEY: KEY_HELP,
      ALPHASMS_VIBER_SENDER: 'the sender of Viber, connected under a contract',
      ALPHASMS_TO: TO_HELP,
    },
    cases: VIBER_CASES,
  }),
];

module.exports = { ALPHASMS_ROUTES };
