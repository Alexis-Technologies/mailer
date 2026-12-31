// Not ported: the live runs of ./sinch, on the free credit of a new account: it
// writes to the numbers the account verified, from the test number Sinch lends,
// and lasts for a few SMS, so the route sends as few as it can. The app and its
// region are found by the access key. Sinch tells the delivery of a message to a
// callback alone, so a run shows that it took the SMS; that they arrived is to
// be seen on the phone before its record is committed.
const assert = require('node:assert/strict');
const { countSegments, createChannelMessage } = require('../../../src/channels/index.js');
const { SinchTransport } = require('../../../src/sinch/index.js');

const env = process.env;
const LABEL = '[E2E] Sinch:';
const REGIONS = ['eu', 'us', 'br'];

const configOf = () => ({
  projectId: env.SINCH_PROJECT_ID,
  appId: env.SINCH_APP_ID,
  keyId: env.SINCH_KEY_ID,
  keySecret: env.SINCH_KEY_SECRET,
  region: env.SINCH_REGION,
  from: env.SINCH_FROM,
});
const messageOf = (fields) => createChannelMessage({ channel: 'sms', to: env.SINCH_TO, ...fields });

// The first app with an SMS channel, in whichever region it was made.
const discover = async () => {
  const key = Buffer.from(`${env.SINCH_KEY_ID}:${env.SINCH_KEY_SECRET}`).toString('base64');
  const headers = { Authorization: `Basic ${key}` };
  const told = [];
  for (const region of REGIONS) {
    const place = `https://${region}.conversation.api.sinch.com/v1/projects`;
    const response = await fetch(`${place}/${env.SINCH_PROJECT_ID}/apps`, { headers });
    const json = await response.json().catch(() => ({}));
    const app = json.apps?.find(({ channel_credentials: channels }) =>
      channels?.some(({ channel }) => channel === 'SMS'),
    );
    if (app !== undefined) return { SINCH_APP_ID: app.id, SINCH_REGION: region };
    const { message = `HTTP ${response.status}` } = json.error ?? json;
    told.push(`${region}: ${json.apps === undefined ? message : `${json.apps.length} apps`}`);
  }
  throw new Error(`Sinch has no app with an SMS channel (${told.join('; ')}).`);
};

const refusalOf = async (config) => {
  const receipt = await new SinchTransport(config).send(messageOf({ text: LABEL }));
  assert.equal(receipt.successful, false);
  const told = receipt.errorMessages.join(', ');
  assert.equal(receipt.retryable, false, told);
  return { ...receipt.errors[0], told };
};

const CASES = [
  {
    title: 'should send a text of Cyrillic in its parts, with a reference and an expiry',
    run: async () => {
      const text = `${LABEL} ваш код 482913, він діє десять хвилин. Нікому його не кажіть. 🎉`;
      const message = messageOf({
        text,
        priority: 'high',
        metadata: { correlationId: 'mailer-e2e' },
        expiresAt: new Date(Date.now() + 10 * 60_000),
      });
      const receipt = await new SinchTransport(configOf()).send(message);
      assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
      assert.equal(receipt.segments, countSegments(text).segments);
    },
  },
  {
    title: 'should tell an app that is not of the project as a configuration',
    run: async () => {
      const config = { ...configOf(), appId: '01ARZ3NDEKTSV4RRFFQ69G5FAV' };
      const { category, told } = await refusalOf(config);
      assert.equal(category, 'configuration', told);
    },
  },
];

const SINCH_ROUTES = [
  {
    id: 'sinch',
    name: 'Sinch',
    subpath: 'sinch',
    channel: 'sms',
    exempt: 'as Sinch refused the sign-up of its maintainer, so there is no account to run it on',
    Transport: SinchTransport,
    needs: [
      'SINCH_PROJECT_ID',
      'SINCH_KEY_ID',
      'SINCH_KEY_SECRET',
      'SINCH_FROM',
      'SINCH_TO',
      'SINCH_APP_ID',
      'SINCH_REGION',
    ],
    found: ['SINCH_APP_ID', 'SINCH_REGION'],
    help: {
      SINCH_PROJECT_ID: 'the project id of the dashboard, a UUID',
      SINCH_KEY_ID:
        'the access key ID the wizard "Get started with SMS" makes, or Settings, Access keys',
      SINCH_KEY_SECRET: 'the secret of that key, shown once',
      SINCH_FROM: 'the free test number of the account, as +12025550143',
      SINCH_TO: 'the number you signed up with, as +380671234567',
    },
    discover,
    config: configOf,
    refused: () => ({ ...configOf(), keySecret: 'invalid' }),
    message: ({ text }) => messageOf({ text }),
    cases: CASES,
  },
];

module.exports = { SINCH_ROUTES };
