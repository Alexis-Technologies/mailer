// Not ported: the live runs of ./teams: a webhook of the Workflows app, which
// posts to a channel, and a bot, which writes to the person who installed its
// app. A webhook answers 202 before its flow has posted the card, and a bot
// reads nothing back, so that the messages are there, and whole, is to be seen
// in Teams before a record is committed.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createChannelMessage } = require('../../../src/channels/index.js');
const { TeamsTransport } = require('../../../src/teams/index.js');
const { PICTURE_URL, waitFor } = require('./capture.js');

const env = process.env;
const LINK = 'https://mailerat.vercel.app/';
// The service URL of a bot that has got no activity to read it from.
const SERVICE_URL = 'https://smba.trafficmanager.net/teams/';
const INSTALL_MILLISECONDS = 600_000;
// The room of the activity, or the card, around the longest text.
const ROOM = 1024;
const LINE = 100;

const botOf = (clientSecret) => ({
  bot: { appId: env.TEAMS_APP_ID, clientSecret, tenantId: env.TEAMS_TENANT_ID },
});

// The most characters of a text: 28 KB of JSON to a webhook, and 100 KB of
// UTF-16, two bytes each, from a bot.
const WEBHOOK = {
  label: '[E2E] Teams webhook:',
  longest: 28 * 1024 - ROOM,
  state: 'accepted',
  id: /^webhook:./,
  config: () => ({ webhookUrl: env.TEAMS_WEBHOOK_URL }),
  to: () => ({}),
};
const BOT = {
  label: '[E2E] Teams bot:',
  longest: 50 * 1024 - ROOM,
  state: 'sent',
  id: /./,
  config: () => botOf(env.TEAMS_CLIENT_SECRET),
  to: () => ({
    to: { serviceUrl: env.TEAMS_SERVICE_URL, conversationId: env.TEAMS_CONVERSATION_ID },
  }),
};

const post = (way, fields, config = way.config()) => {
  const message = createChannelMessage({ channel: 'teams', ...way.to(), ...fields });
  return new TeamsTransport(config).send(message);
};

const posted = async (way, fields) => {
  const receipt = await post(way, fields);
  assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
  assert.equal(receipt.state, way.state);
  assert.match(receipt.messageId, way.id);
};

const refusedWebhook = async (webhookUrl) => {
  const receipt = await post(WEBHOOK, { text: `${WEBHOOK.label} refused.` }, { webhookUrl });
  assert.equal(receipt.successful, false);
  const told = receipt.errorMessages.join(', ');
  assert.equal(receipt.errors[0].category, 'auth', told);
  assert.equal(receipt.retryable, false, told);
  // Its words, not the JSON they came in, and never the signature of the URL.
  assert.ok(!told.includes('{"'), told);
  assert.ok(!told.includes(new URL(webhookUrl).searchParams.get('sig')), 'the signature is told');
};

// Numbered paragraphs, so that what is missing of a long text is told by its
// end. JSON writes each of their line ends in two characters.
const longest = ({ label, longest: length }) => {
  const mark = randomUUID().slice(0, 8);
  const lines = Math.floor(length / LINE);
  const first = `${label} ${lines} lines, the last is ${mark}.${lines - 1}`;
  let text = `${first.padEnd(LINE - 4, '.')}\n\n`;
  for (let i = 1; i < lines; i++) text += `${`${mark}.${i};`.padEnd(LINE - 4, '.')}\n\n`;
  return text;
};

const invoiceOf = (label) => ({
  contentType: 'application/vnd.microsoft.card.adaptive',
  content: {
    type: 'AdaptiveCard',
    version: '1.4',
    body: [
      { type: 'TextBlock', size: 'Large', text: `${label} Invoice 42` },
      { type: 'FactSet', facts: [{ title: 'Total', value: '100 UAH' }] },
    ],
  },
});

// The tests both ways share, each through its own.
const sharedCasesOf = (way) => [
  {
    title: 'should post Markdown, a picture and buttons of both kinds',
    run: () =>
      posted(way, {
        text: `${way.label} **жирний**, _курсив_, [посилання](${LINK}), 5 < 6 & "7", єҐ 🎉`,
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
      posted(way, {
        text: way === WEBHOOK ? 'replaced by the payload' : undefined,
        payload: { attachments: [invoiceOf(way.label)], summary: 'Invoice 42' },
      }),
  },
  { title: 'should post the longest text', run: () => posted(way, { text: longest(way) }) },
];

const webhookCases = [
  ...sharedCasesOf(WEBHOOK),
  {
    title: 'should tell a workflow that is none as refused credentials',
    run: () => {
      const none = `/workflows/${'0'.repeat(32)}`;
      const url = env.TEAMS_WEBHOOK_URL.replace(/\/workflows\/[^/]+/, none);
      assert.notEqual(url, env.TEAMS_WEBHOOK_URL, 'the URL names no workflow');
      return refusedWebhook(url);
    },
  },
];

const botCases = [
  ...sharedCasesOf(BOT),
  {
    title: 'should post a text of Markdown with no card, its lines kept',
    run: () =>
      posted(BOT, {
        text: `${BOT.label} **жирний**, _курсив_, [посилання](${LINK}) 🎉\nдругий рядок\n\nабзац`,
      }),
  },
  {
    title: 'should mention a person by the entity of a payload',
    run: () => {
      const text = '<at>You</at>';
      const mentioned = { id: env.TEAMS_USER_ID, name: 'You' };
      return posted(BOT, {
        text: `${BOT.label} ${text}, mentioned.`,
        payload: { entities: [{ type: 'mention', text, mentioned }] },
      });
    },
  },
  {
    title: 'should refuse in verify() a secret that is none',
    run: () => assert.rejects(new TeamsTransport(botOf('invalid')).verify()),
  },
];

// Opens the chat of the bot with the person, once they have installed its app.
const discover = async (say) => {
  let token;
  let reason;
  const keepToken = async (url, init) => {
    const response = await fetch(url, init);
    const json = await response.clone().json();
    token = json.access_token;
    return response;
  };
  const look = async () => {
    try {
      await new TeamsTransport({ ...BOT.config(), fetch: keepToken }).verify();
      const response = await fetch(`${SERVICE_URL}v3/conversations`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bot: { id: `28:${env.TEAMS_APP_ID}` },
          members: [{ id: env.TEAMS_USER_ID }],
          tenantId: env.TEAMS_TENANT_ID,
          channelData: { tenant: { id: env.TEAMS_TENANT_ID } },
          isGroup: false,
        }),
      });
      const json = await response.json().catch(() => ({}));
      reason = json.error?.message ?? json.message ?? `HTTP ${response.status}`;
      return json.id;
    } catch (error) {
      // A new secret is refused for a while.
      reason = error.message;
      return undefined;
    }
  };
  say('Opening the chat of the bot, once its app is installed…');
  const id = await waitFor(look, 'no chat', INSTALL_MILLISECONDS).catch(() => undefined);
  if (id === undefined) throw new Error(`Teams opened no chat of the bot: ${reason}`);
  return { TEAMS_SERVICE_URL: SERVICE_URL, TEAMS_CONVERSATION_ID: id };
};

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
    config: WEBHOOK.config,
    refused: () => ({ webhookUrl: env.TEAMS_WEBHOOK_URL.replace(/sig=[^&]+/, 'sig=invalid') }),
    message: ({ text, buttons, media }) =>
      createChannelMessage({ channel: 'teams', text, buttons, media }),
    cases: webhookCases,
  },
  {
    id: 'teams-bot',
    name: 'Teams bot',
    subpath: 'teams',
    channel: 'teams',
    Transport: TeamsTransport,
    needs: [
      'TEAMS_APP_ID',
      'TEAMS_TENANT_ID',
      'TEAMS_USER_ID',
      'TEAMS_CLIENT_SECRET',
      'TEAMS_SERVICE_URL',
      'TEAMS_CONVERSATION_ID',
    ],
    intro: 'In the Developer Portal of Teams, an app with a bot of the personal scope, installed.',
    help: {
      TEAMS_APP_ID: 'the id of the bot, a UUID',
      TEAMS_TENANT_ID: 'the id of the tenant, a UUID',
      TEAMS_USER_ID: 'the object id of your user in Microsoft Entra, a UUID',
      TEAMS_CLIENT_SECRET: 'Tools, Bot management, the bot, Client secrets: shown once',
    },
    found: ['TEAMS_SERVICE_URL', 'TEAMS_CONVERSATION_ID'],
    discover,
    config: BOT.config,
    refused: () => botOf('invalid'),
    invalid: ({ text }) => {
      const to = { serviceUrl: env.TEAMS_SERVICE_URL, conversationId: '19:none@thread.tacv2' };
      return createChannelMessage({ channel: 'teams', to, text });
    },
    message: ({ text, buttons, media }) =>
      createChannelMessage({ channel: 'teams', ...BOT.to(), text, buttons, media }),
    cases: botCases,
  },
];

module.exports = { TEAMS_ROUTES };
