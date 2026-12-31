// Not ported: the live runs of ./vonage, on the free credit of a new account:
// it writes to the numbers the account verified, adds a line of its own to each
// text, and lasts for a few SMS, so the route sends as few as it can.
const assert = require('node:assert/strict');
const { countSegments, createChannelMessage } = require('../../../src/channels/index.js');
const { VonageTransport } = require('../../../src/vonage/index.js');
const { captureAnswers } = require('./capture.js');

const env = process.env;
const LABEL = '[E2E] Vonage:';
// The sender the console of a new account sends from.
const FROM = 'Vonage APIs';

const configOf = () => ({
  apiKey: env.VONAGE_API_KEY,
  apiSecret: env.VONAGE_API_SECRET,
  from: env.VONAGE_FROM ?? FROM,
});
const messageOf = (fields) =>
  createChannelMessage({ channel: 'sms', to: env.VONAGE_TO, ...fields });

const CASES = [
  {
    title: 'should send a text of Cyrillic in its parts, with a reference and an expiry',
    run: async () => {
      const text = `${LABEL} ваш код 482913, він діє десять хвилин. Нікому його не кажіть. 🎉`;
      const { fetch, answers } = captureAnswers();
      const message = messageOf({
        text,
        metadata: { correlationId: 'mailer-e2e' },
        expiresAt: new Date(Date.now() + 10 * 60_000),
      });
      const receipt = await new VonageTransport({ ...configOf(), fetch }).send(message);
      assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
      const [answer] = answers;
      assert.equal(receipt.segments, Number(answer['message-count']));
      assert.equal(receipt.messageId, answer.messages[0]['message-id']);
      assert.equal(answer.messages[0]['client-ref'], 'mailer-e2e');
      // On the free credit the line Vonage adds takes room of its own.
      assert.ok(receipt.segments >= countSegments(text).segments, `${receipt.segments}`);
    },
  },
  {
    title: 'should tell a number it may not write to, not retry it',
    run: async () => {
      const message = createChannelMessage({ channel: 'sms', to: '+15005550001', text: LABEL });
      const receipt = await new VonageTransport(configOf()).send(message);
      assert.equal(receipt.successful, false);
      const told = receipt.errorMessages.join(', ');
      assert.equal(receipt.retryable, false, told);
      // 29 on the free credit, whose numbers are verified; 6 after it.
      const { category } = receipt.errors[0];
      assert.ok(['configuration', 'invalid-recipient'].includes(category), `${category}: ${told}`);
    },
  },
];

const VONAGE_ROUTES = [
  {
    id: 'vonage',
    name: 'Vonage',
    subpath: 'vonage',
    channel: 'sms',
    Transport: VonageTransport,
    needs: ['VONAGE_API_KEY', 'VONAGE_API_SECRET', 'VONAGE_TO'],
    help: {
      VONAGE_API_KEY: 'the home page of the dashboard, API key',
      VONAGE_API_SECRET: 'API settings of the dashboard, API secret',
      VONAGE_TO: 'the number you signed up with, as +380671234567',
    },
    config: configOf,
    refused: () => ({ ...configOf(), apiSecret: 'invalid' }),
    message: ({ text }) => messageOf({ text }),
    cases: CASES,
  },
];

module.exports = { VONAGE_ROUTES };
