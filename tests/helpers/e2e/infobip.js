// Not ported: the live runs of ./infobip, on the free trial of a new account:
// fifteen SMS in fourteen days, to the numbers it verified, from the test
// sender Infobip lends, so the route sends as few as it can. What became of an
// SMS is read from the logs of the account.
const assert = require('node:assert/strict');
const { countSegments, createChannelMessage } = require('../../../src/channels/index.js');
const { InfobipTransport } = require('../../../src/infobip/index.js');
const { waitFor } = require('./capture.js');

const env = process.env;
const LABEL = '[E2E] Infobip:';
// Within the minute a test has.
const DELIVERY_MILLISECONDS = 45_000;
const FINAL = new Set(['DELIVERED', 'UNDELIVERABLE', 'EXPIRED', 'REJECTED']);
// No operator of Ukraine has the prefix 00; on trial the number is not
// verified either, which may be told first.
const NO_NUMBER = '+380001234567';
const REFUSALS = new Set(['invalid-recipient', 'configuration']);

const configOf = () => ({
  apiKey: env.INFOBIP_API_KEY,
  baseUrl: env.INFOBIP_BASE_URL,
  from: env.INFOBIP_FROM,
});
const messageOf = (fields) =>
  createChannelMessage({
    channel: 'sms',
    to: env.INFOBIP_TO,
    expiresAt: new Date(Date.now() + 10 * 60_000),
    ...fields,
  });
const send = (message, config = configOf()) => new InfobipTransport(config).send(message);

// The log of a message, once its outcome is known.
const outcomeOf = async (messageId) => {
  const host = env.INFOBIP_BASE_URL.replace(/^https:\/\//, '').replace(/\/$/, '');
  const url = `https://${host}/sms/3/logs?messageId=${encodeURIComponent(messageId)}`;
  let last = 'not in the logs';
  const look = async () => {
    const response = await fetch(url, { headers: { Authorization: `App ${env.INFOBIP_API_KEY}` } });
    const { results = [], description } = await response.json();
    const log = results.find((result) => result.messageId === messageId);
    last = log?.status.name ?? description ?? last;
    return FINAL.has(log?.status.groupName) ? log : undefined;
  };
  const log = await waitFor(look, 'no outcome', DELIVERY_MILLISECONDS).catch(() => undefined);
  if (log === undefined) throw new Error(`Infobip tells no outcome of the SMS: ${last}`);
  return log;
};

const CASES = [
  {
    title: 'should deliver a text of Cyrillic in the parts of its receipt',
    run: async () => {
      const text = `${LABEL} ваш код 482913, він діє десять хвилин. Нікому його не кажіть. 🎉`;
      const receipt = await send(
        messageOf({ text, metadata: { correlationId: 'mailer-e2e' }, priority: 'high' }),
      );
      assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
      assert.equal(receipt.segments, countSegments(text).segments);
      const { status, error, messageCount } = await outcomeOf(receipt.messageId);
      assert.equal(status.groupName, 'DELIVERED', `${status.name}, ${error?.name}`);
      assert.equal(messageCount, receipt.segments);
    },
  },
  {
    title: 'should refuse a number that is none, or not verified on trial, not retry it',
    run: async () => {
      const receipt = await send(messageOf({ to: NO_NUMBER, text: `${LABEL} refused.` }));
      assert.equal(receipt.successful, false);
      const told = receipt.errorMessages.join(', ');
      assert.ok(REFUSALS.has(receipt.errors[0].category), `${receipt.errors[0].category}: ${told}`);
      assert.equal(receipt.retryable, false, told);
    },
  },
];

const INFOBIP_ROUTES = [
  {
    id: 'infobip',
    name: 'Infobip',
    subpath: 'infobip',
    channel: 'sms',
    Transport: InfobipTransport,
    needs: ['INFOBIP_BASE_URL', 'INFOBIP_API_KEY', 'INFOBIP_FROM', 'INFOBIP_TO'],
    help: {
      INFOBIP_BASE_URL: 'the API base URL of the homepage, xyz123.api.infobip.com',
      INFOBIP_API_KEY: 'the API key beside it',
      INFOBIP_FROM: 'the test sender of the example of Get started with SMS, such as ServiceSMS',
      INFOBIP_TO: 'the number you signed up with, as +380671234567',
    },
    config: configOf,
    refused: () => ({ ...configOf(), apiKey: 'invalid' }),
    message: ({ text }) => messageOf({ text }),
    cases: CASES,
  },
];

module.exports = { INFOBIP_ROUTES };
