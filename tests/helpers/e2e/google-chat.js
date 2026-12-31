// Not ported: the live runs of ./google-chat: the webhook of a space, and a
// Chat app. The answer to a webhook names the message and its thread alone, so
// how the messages look is to be seen in the space before a record is
// committed.
const assert = require('node:assert/strict');
const { randomUUID, generateKeyPairSync } = require('node:crypto');
const { createChannelMessage } = require('../../../src/channels/index.js');
const { GoogleChatTransport } = require('../../../src/google-chat/index.js');
const { PICTURE_URL, captureAnswers } = require('./capture.js');

const env = process.env;
const LABEL = '[E2E] Google Chat webhook:';
const LINK = 'https://mailerat.vercel.app/';
const MAX_BYTES = 32_000;
// The room of `{"text":""}`, and of the end of each line, two bytes of JSON.
const LINE = 100;

const webhookConfig = () => ({ webhookUrl: env.GOOGLE_CHAT_WEBHOOK_URL });

const send = async (fields, config = webhookConfig()) => {
  const { fetch, answers } = captureAnswers();
  const transport = new GoogleChatTransport({ ...config, fetch });
  const receipt = await transport.send(createChannelMessage({ channel: 'google-chat', ...fields }));
  return { receipt, answer: answers.at(-1) };
};

const posted = async (fields) => {
  const { receipt, answer } = await send(fields);
  assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
  assert.equal(receipt.state, 'sent');
  assert.equal(receipt.messageId, answer.name);
  assert.match(receipt.messageId, /^spaces\/[^/]+\/messages\/./);
  return answer;
};

const refused = async (fields, category, config) => {
  const { receipt } = await send(fields, config);
  assert.equal(receipt.successful, false);
  const told = receipt.errorMessages.join(', ');
  assert.equal(receipt.errors[0].category, category, told);
  assert.equal(receipt.retryable, false, told);
};

const changed = (pattern, replacement) => {
  const webhookUrl = env.GOOGLE_CHAT_WEBHOOK_URL.replace(pattern, replacement);
  assert.notEqual(webhookUrl, env.GOOGLE_CHAT_WEBHOOK_URL, 'the URL is not that of a webhook');
  return { webhookUrl };
};

// Numbered lines, so that what is missing of a long text is told by its end.
const longest = () => {
  const mark = randomUUID().slice(0, 8);
  const lines = Math.floor((MAX_BYTES - LINE) / LINE);
  let text = `${LABEL} ${lines} lines, the last is ${mark}.${lines - 1}`.padEnd(LINE - 2, ' ');
  for (let i = 1; i < lines; i++) text += `\n${`${mark}.${i};`.padEnd(LINE - 2, '.')}`;
  return text;
};

const WEBHOOK_CASES = [
  {
    title: 'should post a text in the markup of Chat',
    run: () =>
      posted({ text: `${LABEL} *жирний*, _курсив_, <${LINK}|посилання>, 5 > 3 & "7", єҐ 🎉` }),
  },
  {
    title: 'should post a text in Markdown when the payload says so',
    run: () =>
      posted({
        text: `${LABEL} **жирний**, *курсив*, [посилання](${LINK})`,
        payload: { markupSyntax: 'MARKUP_SYNTAX_MARKDOWN' },
      }),
  },
  {
    title: 'should notify nobody a text names, in either markup',
    run: async () => {
      await posted({ text: `${LABEL} <users/all>, unasked.` });
      await posted({
        text: `${LABEL} <chat-user data-user="users/all">, unasked.`,
        payload: { markupSyntax: 'MARKUP_SYNTAX_MARKDOWN' },
      });
    },
  },
  {
    title: 'should post a picture and a button as a card after the text',
    run: () =>
      posted({
        text: `${LABEL} a card.`,
        media: [{ url: PICTURE_URL, contentType: 'image/png', caption: 'The logo' }],
        buttons: [{ type: 'url', text: 'Open', url: LINK }],
      }),
  },
  {
    title: 'should post the card of a payload',
    run: () => {
      const invoice = { decoratedText: { topLabel: 'Total', text: '100 UAH' } };
      const card = { header: { title: 'Invoice 42' }, sections: [{ widgets: [invoice] }] };
      return posted({
        text: `${LABEL} a payload.`,
        payload: { cardsV2: [{ cardId: 'invoice', card }] },
      });
    },
  },
  {
    title: 'should reply in the thread of its key',
    run: async () => {
      const thread = randomUUID();
      const first = await posted({ text: `${LABEL} a thread.`, thread });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const reply = await posted({ text: `${LABEL} a reply.`, thread });
      assert.ok(first.thread.name);
      assert.equal(reply.thread.name, first.thread.name);
    },
  },
  { title: 'should post the longest text', run: () => posted({ text: longest() }) },
  {
    title: 'should tell a card Chat refuses as validation',
    run: () =>
      refused(
        {
          text: 'x',
          payload: { cardsV2: [{ card: { sections: [{ widgets: [{ nope: {} }] }] } }] },
        },
        'validation',
      ),
  },
  {
    title: 'should tell a space that is none as refused credentials',
    run: () =>
      refused(
        { text: `${LABEL} refused.` },
        'auth',
        changed(/spaces\/[^/]+/, 'spaces/AAAAAAAAAAA'),
      ),
  },
];

const GOOGLE_CHAT_ROUTES = [
  {
    id: 'google-chat-webhook',
    name: 'Google Chat webhook',
    subpath: 'google-chat',
    channel: 'google-chat',
    Transport: GoogleChatTransport,
    needs: ['GOOGLE_CHAT_WEBHOOK_URL'],
    intro: 'In a space of Google Chat of a Workspace, its name, Apps & integrations, Add webhooks.',
    help: {
      GOOGLE_CHAT_WEBHOOK_URL: 'the ⋮ of the webhook, Copy link: https://chat.googleapis.com/…',
    },
    config: webhookConfig,
    refused: () => changed(/token=[^&]+/, 'token=invalid'),
    message: ({ text, buttons, media }) =>
      createChannelMessage({
        channel: 'google-chat',
        text,
        buttons: buttons?.filter((button) => button.type === 'url'),
        media,
      }),
    cases: WEBHOOK_CASES,
  },
  {
    id: 'google-chat-app',
    name: 'Google Chat app',
    subpath: 'google-chat',
    channel: 'google-chat',
    Transport: GoogleChatTransport,
    // The service account of a Chat app, and a space it was added to.
    needs: ['GOOGLE_CHAT_SERVICE_ACCOUNT', 'GOOGLE_CHAT_SPACE'],
    config: () => ({ serviceAccount: JSON.parse(env.GOOGLE_CHAT_SERVICE_ACCOUNT) }),
    refused: () => ({
      serviceAccount: {
        ...JSON.parse(env.GOOGLE_CHAT_SERVICE_ACCOUNT),
        private_key: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({
          type: 'pkcs8',
          format: 'pem',
        }),
      },
    }),
    message: ({ text, buttons, media }) =>
      createChannelMessage({
        channel: 'google-chat',
        to: env.GOOGLE_CHAT_SPACE,
        text,
        buttons: buttons?.filter((button) => button.type === 'url'),
        media,
      }),
  },
];

module.exports = { GOOGLE_CHAT_ROUTES };
