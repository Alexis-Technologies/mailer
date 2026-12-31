// Not ported: the live runs of ./teams: a webhook of the Workflows app, which
// posts to a channel, and a bot of the Bot Framework. A webhook answers 202
// before its flow has posted the card, so its run shows that Teams took the
// cards; that they were posted is to be seen in the channel before its record
// is committed.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createChannelMessage } = require('../../../src/channels/index.js');
const { TeamsTransport } = require('../../../src/teams/index.js');
const { PICTURE_URL } = require('./capture.js');

const env = process.env;
const LABEL = '[E2E] Teams webhook:';
const LINK = 'https://mailerat.vercel.app/';
// The room of the longest text within 28 KB: the card around it, and its lines
// ends, which JSON writes in two bytes.
const CARD_ROOM = 1024;
const MAX_BYTES = 28 * 1024;

const webhookConfig = () => ({ webhookUrl: env.TEAMS_WEBHOOK_URL });

const post = async (fields, config = webhookConfig()) => {
  const message = createChannelMessage({ channel: 'teams', ...fields });
  return new TeamsTransport(config).send(message);
};

const posted = async (fields) => {
  const receipt = await post(fields);
  assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
  assert.equal(receipt.state, 'accepted');
  assert.match(receipt.messageId, /^webhook:./);
};

const refused = async (webhookUrl, category) => {
  const receipt = await post({ text: `${LABEL} refused.` }, { webhookUrl });
  assert.equal(receipt.successful, false);
  const told = receipt.errorMessages.join(', ');
  assert.equal(receipt.errors[0].category, category, told);
  assert.equal(receipt.retryable, false, told);
  // Its words, not the JSON they came in, and never the signature of the URL.
  assert.ok(!told.includes('{"'), told);
  assert.ok(!told.includes(new URL(webhookUrl).searchParams.get('sig')), 'the signature is told');
};

// Numbered lines, so that what is missing of a long text is told by its end.
const longest = () => {
  const mark = randomUUID().slice(0, 8);
  const lines = Math.floor((MAX_BYTES - CARD_ROOM) / 101);
  let text = `${LABEL} ${lines} lines, the last is ${mark}.${lines - 1}\n\n`.padEnd(98, ' ');
  for (let i = 1; i < lines; i++) text += `${`${mark}.${i};`.padEnd(97, '.')}\n\n`;
  return text;
};

const WEBHOOK_CASES = [
  {
    title: 'should post a card of Markdown, a picture and buttons of both kinds',
    run: () =>
      posted({
        text: `${LABEL} **жирний**, _курсив_, [посилання](${LINK}), 5 < 6 & "7", єҐ 🎉`,
        media: [{ url: PICTURE_URL, contentType: 'image/png', caption: 'The logo' }],
        buttons: [
          { type: 'url', text: 'Open', url: LINK },
          { type: 'reply', text: 'Confirm', id: 'confirm:42' },
        ],
      }),
  },
  {
    title: 'should post the card of a payload',
    run: () =>
      posted({
        text: 'replaced by the payload',
        payload: {
          attachments: [
            {
              contentType: 'application/vnd.microsoft.card.adaptive',
              content: {
                type: 'AdaptiveCard',
                version: '1.4',
                body: [
                  { type: 'TextBlock', size: 'Large', text: `${LABEL} Invoice 42` },
                  { type: 'FactSet', facts: [{ title: 'Total', value: '100 UAH' }] },
                ],
              },
            },
          ],
        },
      }),
  },
  { title: 'should post the longest card', run: () => posted({ text: longest() }) },
  {
    title: 'should tell a workflow that is none as refused credentials',
    run: () => {
      const none = env.TEAMS_WEBHOOK_URL.replace(
        /\/workflows\/[^/]+/,
        `/workflows/${'0'.repeat(32)}`,
      );
      assert.notEqual(none, env.TEAMS_WEBHOOK_URL, 'the URL names no workflow');
      return refused(none, 'auth');
    },
  },
];

const botOf = (clientSecret) => ({
  bot: {
    appId: env.TEAMS_APP_ID,
    clientSecret,
    ...(env.TEAMS_TENANT_ID && { tenantId: env.TEAMS_TENANT_ID }),
  },
});

const TEAMS_ROUTES = [
  {
    id: 'teams-webhook',
    name: 'Teams webhook',
    subpath: 'teams',
    channel: 'teams',
    Transport: TeamsTransport,
    needs: ['TEAMS_WEBHOOK_URL'],
    intro: [
      'In Teams, the ... of a channel, Workflows: the template "Send webhook alerts to a channel"',
      '(not the one of specific people, nor of an org). Save it, and copy its webhook URL.',
    ].join('\n'),
    help: { TEAMS_WEBHOOK_URL: 'the webhook URL of the details page of the workflow, https://…' },
    config: webhookConfig,
    refused: () => ({ webhookUrl: env.TEAMS_WEBHOOK_URL.replace(/sig=[^&]+/, 'sig=invalid') }),
    message: ({ text, buttons, media }) =>
      createChannelMessage({ channel: 'teams', text, buttons, media }),
    cases: WEBHOOK_CASES,
  },
  {
    id: 'teams-bot',
    name: 'Teams bot',
    subpath: 'teams',
    channel: 'teams',
    Transport: TeamsTransport,
    // The app of a bot, and a conversation it is in (from an activity it got).
    needs: ['TEAMS_APP_ID', 'TEAMS_CLIENT_SECRET', 'TEAMS_SERVICE_URL', 'TEAMS_CONVERSATION_ID'],
    config: () => botOf(env.TEAMS_CLIENT_SECRET),
    refused: () => botOf('invalid'),
    message: ({ text, buttons, media }) =>
      createChannelMessage({
        channel: 'teams',
        to: { serviceUrl: env.TEAMS_SERVICE_URL, conversationId: env.TEAMS_CONVERSATION_ID },
        text,
        buttons,
        media,
      }),
  },
];

module.exports = { TEAMS_ROUTES };
