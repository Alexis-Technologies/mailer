// Not ported: the live runs of ./turbosms, on the ten SMS a new account is
// given. Until the account has a sender of its own it writes from those of
// TurboSMS, a text that says it is a test; in Viber to the number of its
// profile alone. What became of a message is asked of the API.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { countSegments, createChannelMessage } = require('../../../src/channels/index.js');
const { TurboSmsTransport } = require('../../../src/turbosms/index.js');
const { waitFor } = require('./capture.js');

const env = process.env;
// What the rules of TurboSMS ask of a test message.
const TEST = 'Test.';
const LINK = 'https://mailerat.vercel.app/';
// Within the minute a test has.
const DELIVERY_MILLISECONDS = 40_000;
// TurboSMS takes five messages to one number in ten seconds.
const REST_MILLISECONDS = 10_000;
const FINAL = new Set(['Delivered', 'Read', 'Expired', 'Undelivered', 'Rejected', 'Failed']);
const GOING = new Set(['Queued', 'Accepted', 'Sent', 'Delivered', 'Read']);

const SMS = {
  channel: 'sms',
  label: `${TEST} [E2E] TurboSMS:`,
  config: () => ({ token: env.TURBOSMS_TOKEN, sender: env.TURBOSMS_SENDER }),
};
const VIBER = {
  channel: 'viber',
  label: `${TEST} [E2E] TurboSMS Viber:`,
  config: () => ({ token: env.TURBOSMS_TOKEN, viberSender: env.TURBOSMS_VIBER_SENDER }),
};

const rest = () => new Promise((resolve) => setTimeout(resolve, REST_MILLISECONDS));
const messageOf = (way, fields) =>
  createChannelMessage({ channel: way.channel, to: env.TURBOSMS_TO, ...fields });

const sent = async (way, fields, config = way.config()) => {
  const receipt = await new TurboSmsTransport(config).send(messageOf(way, fields));
  assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
  return receipt;
};

// The status of a message once it is final, or as it is after the wait: an
// operator may take minutes to tell.
const statusOf = async (messageId) => {
  let last;
  const look = async () => {
    const response = await fetch('https://api.turbosms.ua/message/status.json', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.TURBOSMS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ messages: [messageId] }),
    });
    const { response_result: results, response_status: told } = await response.json();
    last = results?.[0] ?? { status: told };
    return FINAL.has(last.status) ? last : undefined;
  };
  return waitFor(look, 'no status', DELIVERY_MILLISECONDS).catch(() => last);
};

const assertGoing = async (receipt, channel) => {
  const status = await statusOf(receipt.messageId);
  const told = `${status.status} ${status.rejected_status ?? ''}`;
  assert.ok(GOING.has(status.status), told);
  assert.equal(status.channel, channel, told);
};

const SMS_CASES = [
  {
    title: 'should send a text of Cyrillic in its parts, which the operator takes',
    run: async () => {
      await rest();
      const text = `${SMS.label} ваш код 482913, він діє десять хвилин. Нікому його не кажіть. 🎉`;
      const receipt = await sent(SMS, { text });
      assert.equal(receipt.segments, countSegments(text).segments);
      await assertGoing(receipt, 'sms');
    },
  },
  {
    title: 'should send one SMS for two requests under one sequence_id',
    run: async () => {
      const key = randomUUID();
      const config = { ...SMS.config(), generateId: () => key };
      const first = await sent(SMS, { text: `${SMS.label} once.` }, config);
      const again = await sent(SMS, { text: `${SMS.label} once.` }, config);
      assert.equal(again.messageId, first.messageId);
    },
  },
  {
    title: 'should tell a sender that is not of the account as a configuration',
    run: async () => {
      const text = `${SMS.label} refused.`;
      const message = messageOf(SMS, { from: 'NotMine', text });
      const receipt = await new TurboSmsTransport(SMS.config()).send(message);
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
    run: async () => {
      await rest();
      const receipt = await sent(VIBER, {
        text: `${VIBER.label} *жирний*, _курсив_, 5 < 6 & "7", єҐ 🎉`,
        media: [{ url: `${LINK}logo.png`, contentType: 'image/png' }],
        buttons: [{ type: 'url', text: 'Відкрити', url: LINK }],
        expiresAt: new Date(Date.now() + 10 * 60_000),
      });
      await assertGoing(receipt, 'viber');
    },
  },
];

// The texts of the shared tests, each said to be a test.
const routeOf = (way, fields) => ({
  subpath: 'turbosms',
  channel: way.channel,
  Transport: TurboSmsTransport,
  config: way.config,
  refused: () => ({ ...way.config(), token: 'invalid' }),
  // No operator of Ukraine has the prefix 00.
  invalid: ({ text }) => messageOf(way, { to: '+380001234567', text: `${TEST} ${text}` }),
  message: ({ text }) => messageOf(way, { text: `${TEST} ${text}` }),
  ...fields,
});

const TO_HELP = 'the number you signed up with, as +380671234567';
const TOKEN_HELP = 'Налаштування, API: turn HTTP API on; its token';

const TURBOSMS_ROUTES = [
  routeOf(SMS, {
    id: 'turbosms-sms',
    name: 'TurboSMS',
    needs: ['TURBOSMS_TOKEN', 'TURBOSMS_SENDER', 'TURBOSMS_TO'],
    help: {
      TURBOSMS_TOKEN: TOKEN_HELP,
      TURBOSMS_SENDER: 'a sender (підпис) the form of a new SMS offers',
      TURBOSMS_TO: TO_HELP,
    },
    cases: SMS_CASES,
  }),
  routeOf(VIBER, {
    id: 'turbosms-viber',
    name: 'TurboSMS Viber',
    needs: ['TURBOSMS_TOKEN', 'TURBOSMS_VIBER_SENDER', 'TURBOSMS_TO'],
    help: {
      TURBOSMS_TOKEN: TOKEN_HELP,
      TURBOSMS_VIBER_SENDER: 'the test sender the form of a new Viber message offers',
      TURBOSMS_TO: TO_HELP,
    },
    cases: VIBER_CASES,
  }),
];

module.exports = { TURBOSMS_ROUTES };
