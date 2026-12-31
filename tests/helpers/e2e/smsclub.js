// Not ported: the live runs of ./smsclub, exempt until someone has an account:
// on the few SMS a new one is given and the common sender it writes from, which
// its API names, so a run asks for the token alone. What became of an SMS is
// asked of the API by its id.
const assert = require('node:assert/strict');
const { createChannelMessage } = require('../../../src/channels/index.js');
const { SmsClubTransport } = require('../../../src/smsclub/index.js');
const { waitFor } = require('./capture.js');

const env = process.env;
const LABEL = '[E2E] SMS Club:';
// SMS Club takes no SMS twice within two minutes, so those of a run that
// follows another are not the same.
const RUN = Date.now().toString(36).slice(-4);
// Within the minute a test has.
const DELIVERY_MILLISECONDS = 40_000;
const TAKEN = new Set(['ENROUTE', 'NOREPORT', 'DELIVRD']);

const configOf = () => ({ token: env.SMSCLUB_TOKEN, sender: env.SMSCLUB_SENDER });
const messageOf = (fields) =>
  createChannelMessage({ channel: 'sms', to: env.SMSCLUB_TO, ...fields });
const send = (fields) => new SmsClubTransport(configOf()).send(messageOf(fields));

// The `info` a method of the API answers with.
const infoOf = async (method, body = {}) => {
  const response = await fetch(`https://im.smsclub.mobi/sms/${method}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.SMSCLUB_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const answer = await response.json();
  if (!response.ok) throw new Error(`SMS Club, ${method}: ${answer.message ?? response.status}`);
  return answer.success_request?.info;
};

// The status of an SMS once it was delivered or was not, or as it is after the
// wait: an operator may take minutes to tell.
const statusOf = async (id) => {
  let last;
  const look = async () => {
    last = (await infoOf('status', { id_sms: [id] }))?.[id];
    return last === undefined || last === 'ENROUTE' ? undefined : last;
  };
  return waitFor(look, 'no status', DELIVERY_MILLISECONDS).catch(() => last);
};

const SMSCLUB_CASES = [
  {
    title: 'should send Cyrillic, and take the same SMS at once again as of unknown delivery',
    run: async () => {
      const text = `${LABEL} ваш код 482913, діє 10 хв. Ґ є ї №${RUN}`;
      const receipt = await send({ text });
      assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
      assert.equal(receipt.segments, 1);
      const again = await send({ text });
      const told = again.errorMessages?.join(', ') ?? 'sent twice';
      assert.equal(again.successful, false, told);
      assert.equal(again.deliveryUnknown, true, told);
      assert.equal(again.retryable, false, told);
      const status = await statusOf(receipt.messageId);
      assert.ok(TAKEN.has(status), String(status));
    },
  },
  {
    title: 'should tell a sender that is not of the account as a refusal, not retried',
    run: async () => {
      const receipt = await send({ from: 'NotMine', text: `${LABEL} refused ${RUN}.` });
      const told = receipt.errorMessages?.join(', ') ?? 'sent';
      assert.equal(receipt.successful, false, told);
      assert.equal(receipt.retryable, false, told);
      assert.notEqual(receipt.deliveryUnknown, true, told);
    },
  },
];

// The sender the account may write from, which the API names.
const discover = async (say) => {
  const balance = await infoOf('balance');
  say(`The balance: ${balance?.money} ${balance?.currency}.`);
  const senders = Object.values((await infoOf('originator')) ?? {});
  if (senders.length === 0) {
    throw new Error('The account has no sender yet: its manager gives it the common one.');
  }
  say(`The senders of the account: ${senders.join(', ')}.`);
  return { SMSCLUB_SENDER: senders[0] };
};

const SMSCLUB_ROUTES = [
  {
    id: 'smsclub',
    name: 'SMS Club',
    exempt: 'as its maintainer has no account of SMS Club',
    subpath: 'smsclub',
    channel: 'sms',
    Transport: SmsClubTransport,
    needs: ['SMSCLUB_TOKEN', 'SMSCLUB_SENDER', 'SMSCLUB_TO'],
    help: {
      SMSCLUB_TOKEN: 'Профіль of the account: its token',
      SMSCLUB_TO: 'your number, as +380671234567',
    },
    found: ['SMSCLUB_SENDER'],
    discover,
    config: configOf,
    refused: () => ({ ...configOf(), token: 'invalid' }),
    message: ({ text }) => messageOf({ text: `${text} ${RUN}` }),
    cases: SMSCLUB_CASES,
  },
];

module.exports = { SMSCLUB_ROUTES };
