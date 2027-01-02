// Not ported: the live runs of ./aws-sms, whose credentials are those of a
// profile of the AWS CLI, given by a function at each attempt as those of a
// role are, so no key is asked for nor kept. A new account is in the sandbox: a
// dollar of SMS a month, six to Ukraine, to a number it verified, so the
// messages of the shared tests are dry runs, which AWS checks and sends nothing
// of, but that of the queue, which holds no payload. AWS tells a delivery to an
// event destination alone: that the two SMS of a run came is to be seen on the
// phone before a record is committed.
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { AwsSmsTransport } = require('../../../src/aws-sms/index.js');
const { createChannelMessage } = require('../../../src/channels/index.js');

const env = process.env;
const run = promisify(execFile);
const LABEL = '[E2E] AWS SMS:';
const COUNTRY = 'UA';
const SENDER = 'MailerE2E';
const DRY = { DryRun: true };
// A code that is of no country, which AWS refuses before the sandbox does.
const NO_NUMBER = '+88812345678';

// The credentials of the profile, as a role's: they may run out.
const credentialsOf = async () => {
  const args = ['configure', 'export-credentials', '--profile', env.AWS_SMS_PROFILE];
  const { stdout } = await run('aws', [...args, '--format', 'process']);
  const { AccessKeyId, SecretAccessKey, SessionToken } = JSON.parse(stdout);
  return {
    accessKeyId: AccessKeyId,
    secretAccessKey: SecretAccessKey,
    ...(SessionToken && { sessionToken: SessionToken }),
  };
};

const configOf = () => ({
  credentials: credentialsOf,
  region: env.AWS_SMS_REGION,
  originationIdentity: env.AWS_SMS_FROM,
});
const messageOf = (fields) =>
  createChannelMessage({ channel: 'sms', to: env.AWS_SMS_TO, ...fields });
const send = (fields) => new AwsSmsTransport(configOf()).send(messageOf(fields));

const assertRefused = (receipt, category) => {
  const told = receipt.errorMessages?.join(', ') ?? 'sent';
  assert.equal(receipt.successful, false, told);
  assert.equal(receipt.errors[0].category, category, `${receipt.errors[0].code} ${told}`);
  assert.equal(receipt.retryable, false, told);
};

const AWS_SMS_CASES = [
  {
    title: 'should send Cyrillic with a time to live, a type and a context',
    run: async () => {
      const receipt = await send({
        text: `${LABEL} ваш код 482913, діє 10 хв. Ґ є ї`,
        priority: 'high',
        expiresAt: new Date(Date.now() + 10 * 60_000),
        metadata: { correlationId: 'mailer-e2e' },
      });
      assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
      assert.equal(receipt.segments, 1);
    },
  },
  {
    title: 'should tell a price over the most it may cost as a configuration',
    run: async () => {
      const payload = { ...DRY, MaxPrice: '0.00001' };
      assertRefused(await send({ text: `${LABEL} refused.`, payload }), 'configuration');
    },
  },
  {
    title: 'should tell a number the sandbox did not verify as a configuration',
    run: async () => {
      const receipt = await send({ to: '+380441234567', text: `${LABEL} refused.`, payload: DRY });
      assertRefused(receipt, 'configuration');
      assert.equal(receipt.errors[0].code, 'aws-sms.DESTINATION_PHONE_NUMBER_NOT_VERIFIED');
    },
  },
  {
    title: 'should tell a configuration set that is none as a configuration',
    run: async () => {
      const payload = { ...DRY, ConfigurationSetName: 'mailer-e2e-none' };
      assertRefused(await send({ text: `${LABEL} refused.`, payload }), 'configuration');
    },
  },
];

const aws = async (command, ...args) => {
  const account = ['--profile', env.AWS_SMS_PROFILE, '--region', env.AWS_SMS_REGION];
  const { stdout } = await run('aws', [
    'pinpoint-sms-voice-v2',
    command,
    ...args,
    ...account,
    '--output',
    'json',
  ]);
  return stdout === '' ? {} : JSON.parse(stdout);
};

// The sender of the country, asked of AWS when the account has none.
const findSender = async (say) => {
  const { SenderIds: senders } = await aws(
    'describe-sender-ids',
    '--filters',
    `Name=iso-country-code,Values=${COUNTRY}`,
  );
  if (senders.length > 0) return senders[0].SenderId;
  const sender = await aws(
    'request-sender-id',
    '--sender-id',
    SENDER,
    '--iso-country-code',
    COUNTRY,
  );
  say(`Requested the sender ${sender.SenderId}, ${sender.MonthlyLeasingPrice} dollars a month.`);
  return sender.SenderId;
};

const findNumber = async () => {
  const { VerifiedDestinationNumbers: numbers } = await aws(
    'describe-verified-destination-numbers',
  );
  return numbers.find((number) => number.DestinationPhoneNumber === env.AWS_SMS_TO);
};

// Verifies the number, as the sandbox asks: the code AWS sends it is typed here.
const verifyNumber = async (sender, say, confirm) => {
  const { AccountAttributes: attributes } = await aws('describe-account-attributes');
  const tier = attributes.find((attribute) => attribute.Name === 'ACCOUNT_TIER')?.Value;
  say(`The account is in ${tier}.`);
  if (tier !== 'SANDBOX') return;
  const known = await findNumber();
  if (known?.Status === 'VERIFIED') return;
  if (confirm === undefined) throw new Error('A person has to type the code AWS sends the number.');
  const to = ['--destination-phone-number', env.AWS_SMS_TO];
  const number = known ?? (await aws('create-verified-destination-number', ...to));
  const id = ['--verified-destination-number-id', number.VerifiedDestinationNumberId];
  const by = ['--verification-channel', 'TEXT', '--origination-identity', sender];
  await aws('send-destination-number-verification-code', ...id, ...by);
  const code = await confirm('The code AWS sent to the number: ');
  await aws('verify-destination-number', ...id, '--verification-code', code);
};

const discover = async (say, confirm) => {
  const sender = await findSender(say);
  await verifyNumber(sender, say, confirm);
  return { AWS_SMS_FROM: sender };
};

const AWS_SMS_ROUTES = [
  {
    id: 'aws-sms',
    name: 'AWS SMS',
    subpath: 'aws-sms',
    channel: 'sms',
    Transport: AwsSmsTransport,
    needs: ['AWS_SMS_PROFILE', 'AWS_SMS_REGION', 'AWS_SMS_TO', 'AWS_SMS_FROM'],
    help: {
      AWS_SMS_PROFILE: 'a profile of the AWS CLI, as default',
      AWS_SMS_REGION: 'a region of AWS, as eu-west-1',
      AWS_SMS_TO: 'your number, as +380671234567',
    },
    found: ['AWS_SMS_FROM'],
    discover,
    config: configOf,
    // The key of AWS's documentation, which is of no account.
    refused: () => ({
      credentials: { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'invalid' },
      region: env.AWS_SMS_REGION,
    }),
    message: ({ text }) => messageOf({ text, payload: DRY }),
    invalid: ({ text }) => messageOf({ to: NO_NUMBER, text, payload: DRY }),
    cases: AWS_SMS_CASES,
  },
];

module.exports = { AWS_SMS_ROUTES };
