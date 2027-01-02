// Not ported: the live runs of ./twilio. An account on trial sends the texts
// and the templates of Twilio alone, to the numbers it verified: a route sends
// those there, and its own once the account is upgraded.
const assert = require('node:assert/strict');
const { countSegments, createChannelMessage } = require('../../../src/channels/index.js');
const { TwilioTransport } = require('../../../src/twilio/index.js');
const { waitFor } = require('./capture.js');

const env = process.env;
const SEND_MILLISECONDS = 1_800_000;
const ARRIVE_MILLISECONDS = 45_000;
// A text Twilio sends for an account on trial, by its name.
const TRIAL_TEXT = 'sms_order_confirmation';
const LABEL = '[E2E] Twilio:';

const isTrial = () => env.TWILIO_PLAN === 'Trial';

const read = async (path) => {
  const credentials = Buffer.from(`${env.TWILIO_API_KEY_SID}:${env.TWILIO_API_KEY_SECRET}`);
  const place = `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}`;
  const headers = { Authorization: `Basic ${credentials.toString('base64')}` };
  const response = await fetch(`${place}${path}`, { headers });
  const json = await response.json();
  if (!response.ok) throw new Error(`Twilio: ${json.message}`);
  return json;
};

// The sender and the person of a route, those of the last message the account
// sent on its channel: the page of the console sends the first.
const discoverOf = (prefix, channelPrefix, page) => async (say) => {
  const { type } = await read('.json');
  let isAsked = false;
  const look = async () => {
    const { messages } = await read('/Messages.json?PageSize=100');
    const last = messages.find(({ direction, from }) => {
      if (!direction.startsWith('outbound') || from === null) return false;
      return channelPrefix === '' ? from.startsWith('+') : from.startsWith(channelPrefix);
    });
    if (last !== undefined) return last;
    if (!isAsked) say(`Send yourself one message on the page "${page}": the run waits for it.`);
    isAsked = true;
    return undefined;
  };
  const { from, to } = await waitFor(look, 'No message was sent.', SEND_MILLISECONDS);
  const bare = (address) => address.slice(channelPrefix.length);
  return { TWILIO_PLAN: type, [`${prefix}_FROM`]: bare(from), [`${prefix}_TO`]: bare(to) };
};

const credentials = (secret = env.TWILIO_API_KEY_SECRET) => ({
  accountSid: env.TWILIO_ACCOUNT_SID,
  apiKey: { sid: env.TWILIO_API_KEY_SID, secret },
});
const refusedCredentials = () => credentials('invalid');

const HELP = {
  TWILIO_ACCOUNT_SID: 'the Account SID on the home page of the console, AC…',
  TWILIO_API_KEY_SID: 'API keys & auth tokens, Create API key of type Main, its SID, SK…',
  TWILIO_API_KEY_SECRET: 'the secret shown once beside it',
};
const CREDENTIALS = Object.keys(HELP);

// Sends a message, and waits for the carrier to take it. Twilio blocks a number
// for half an hour (30450) when a run follows another at once.
const arrived = async (config, message) => {
  const receipt = await new TwilioTransport(config).send(message);
  assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
  const look = async () => {
    const sent = await read(`/Messages/${receipt.messageId}.json`);
    return ['accepted', 'queued', 'sending'].includes(sent.status) ? undefined : sent;
  };
  const sent = await waitFor(look, 'Twilio did not send it.', ARRIVE_MILLISECONDS);
  assert.ok(
    ['sent', 'delivered', 'read'].includes(sent.status),
    `${sent.status} ${sent.error_code}`,
  );
  return { receipt, sent };
};

const refusalOf = async (config, message) => {
  const receipt = await new TwilioTransport(config).send(message);
  assert.equal(receipt.successful, false);
  const told = receipt.errorMessages.join(', ');
  assert.equal(receipt.retryable, false, told);
  return { ...receipt.errors[0], told };
};

const smsTo = (to, text) => createChannelMessage({ channel: 'sms', to, text });

const SMS_CASES = [
  {
    title: 'should be taken by the carrier, its segments those of the receipt',
    run: async () => {
      // Cyrillic, of two segments, where the account sends a text of its own.
      const text = `${LABEL} ${'ї'.repeat(60)}`;
      const { receipt, sent } = await arrived(smsConfig(), smsOf({ text }));
      assert.equal(sent.error_code, null);
      assert.equal(receipt.segments, countSegments(sent.body).segments);
    },
  },
  {
    title: 'should tell a sender that is not of the account as a configuration',
    run: async () => {
      const config = { ...credentials(), from: '+12025550143' };
      const { category, told } = await refusalOf(config, smsOf({ text: LABEL }));
      assert.equal(category, 'configuration', told);
    },
  },
];

// What an account on trial refuses, which another sends.
const TRIAL_CASES = [
  {
    title: 'should tell a text of its own, on trial, as a message to correct',
    run: async () => {
      const { category, told } = await refusalOf(smsConfig(), smsTo(env.TWILIO_TO, LABEL));
      assert.equal(category, 'validation', told);
    },
  },
  {
    title: 'should tell a number not verified, on trial, as a configuration',
    run: async () => {
      const { category, told } = await refusalOf(smsConfig(), smsTo('+15005550001', TRIAL_TEXT));
      assert.equal(category, 'configuration', told);
    },
  },
];

const smsConfig = () => ({ ...credentials(), from: env.TWILIO_FROM });
const smsOf = ({ text, media }) =>
  createChannelMessage({
    channel: 'sms',
    to: env.TWILIO_TO,
    text: isTrial() ? TRIAL_TEXT : text,
    media: isTrial() ? undefined : media,
  });

const whatsappConfig = () => ({ ...credentials(), whatsappFrom: env.TWILIO_WHATSAPP_FROM });
const whatsappTemplate = () =>
  createChannelMessage({
    channel: 'whatsapp',
    to: env.TWILIO_WHATSAPP_TO,
    template: { name: env.TWILIO_WHATSAPP_TEMPLATE, language: 'en' },
  });
const whatsappOf = ({ text, media }) =>
  isTrial()
    ? whatsappTemplate()
    : createChannelMessage({ channel: 'whatsapp', to: env.TWILIO_WHATSAPP_TO, text, media });

const TWILIO_ROUTES = [
  {
    id: 'twilio-sms',
    name: 'Twilio',
    subpath: 'twilio',
    channel: 'sms',
    Transport: TwilioTransport,
    needs: [...CREDENTIALS, 'TWILIO_PLAN', 'TWILIO_FROM', 'TWILIO_TO'],
    found: ['TWILIO_PLAN', 'TWILIO_FROM', 'TWILIO_TO'],
    help: HELP,
    discover: discoverOf('TWILIO', '', 'Try out SMS'),
    config: smsConfig,
    refused: () => ({ ...refusedCredentials(), from: env.TWILIO_FROM }),
    message: smsOf,
    // A number that is no phone's; on trial any other is one not verified.
    invalid: isTrial() ? undefined : ({ text }) => smsTo('+15005550001', text),
    cases: isTrial() ? [...SMS_CASES, ...TRIAL_CASES] : SMS_CASES,
  },
  {
    // WhatsApp through Twilio: its sandbox, or a sender it approved.
    id: 'twilio-whatsapp',
    name: 'Twilio WhatsApp',
    subpath: 'twilio',
    channel: 'whatsapp',
    Transport: TwilioTransport,
    needs: [
      ...CREDENTIALS,
      'TWILIO_WHATSAPP_TEMPLATE',
      'TWILIO_PLAN',
      'TWILIO_WHATSAPP_FROM',
      'TWILIO_WHATSAPP_TO',
    ],
    found: ['TWILIO_PLAN', 'TWILIO_WHATSAPP_FROM', 'TWILIO_WHATSAPP_TO'],
    help: {
      ...HELP,
      TWILIO_WHATSAPP_TEMPLATE: 'the ContentSid of the request on the page Try out WhatsApp, HX…',
    },
    discover: discoverOf('TWILIO_WHATSAPP', 'whatsapp:', 'Try out WhatsApp'),
    config: whatsappConfig,
    refused: () => ({ ...refusedCredentials(), whatsappFrom: env.TWILIO_WHATSAPP_FROM }),
    message: whatsappOf,
    cases: [
      {
        title: 'should have a template delivered',
        run: async () => {
          const { sent } = await arrived(whatsappConfig(), whatsappTemplate());
          assert.equal(sent.error_code, null);
          assert.notEqual(sent.body, '');
        },
      },
    ],
  },
  {
    // An account on trial has no RCS: an agent of it, and a phone it invited.
    id: 'twilio-rcs',
    name: 'Twilio RCS',
    exempt: 'as it takes a paid account and an RCS sender, and Twilio names no RCS in Ukraine',
    subpath: 'twilio',
    channel: 'rcs',
    Transport: TwilioTransport,
    needs: [...CREDENTIALS, 'TWILIO_RCS_FROM', 'TWILIO_RCS_TO'],
    help: {
      ...HELP,
      TWILIO_RCS_FROM: 'the id of the RCS sender, after rcs: (brand_xyz_agent)',
      TWILIO_RCS_TO: 'a phone that accepted the invitation of a tester, as +380671234567',
    },
    config: () => ({ ...credentials(), rcsFrom: env.TWILIO_RCS_FROM }),
    refused: () => ({ ...refusedCredentials(), rcsFrom: env.TWILIO_RCS_FROM }),
    message: ({ text }) => createChannelMessage({ channel: 'rcs', to: env.TWILIO_RCS_TO, text }),
  },
];

module.exports = { TWILIO_ROUTES };
