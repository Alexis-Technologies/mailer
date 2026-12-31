// Not ported: the live runs of ./google-chat: the webhook of a space, and a
// Chat app in it. The app reads back what it posted. The answer to a webhook
// names the message and its thread alone, so how its messages look is to be
// seen in the space before its record is committed.
const assert = require('node:assert/strict');
const { randomUUID, generateKeyPairSync } = require('node:crypto');
const { createChannelMessage } = require('../../../src/channels/index.js');
const { GoogleChatTransport } = require('../../../src/google-chat/index.js');
const { createGoogleAuth } = require('../../../src/internal/google-auth.js');
const { PICTURE_URL, captureAnswers, waitFor } = require('./capture.js');
const { waitForKey } = require('./google-key.js');

const env = process.env;
const LINK = 'https://mailerat.vercel.app/';
const API = 'https://chat.googleapis.com/v1';
const SPACE_NAME = 'mailer-e2e';
// The key the console of Google Cloud downloads: its project, and its id.
const KEY_FILE = /-[0-9a-f]{12}\.json$/;
const APP_INTRO = [
  'A project of Google Cloud of the Workspace: turn the Google Chat API on, and fill in its',
  `Configuration. Add the app to the space ${SPACE_NAME}, then make a JSON key of a service account.`,
].join('\n');
const ADD_MILLISECONDS = 1_200_000;
// Google takes a new key at one server and refuses it at the next for a minute
// or so: the run waits for it to be taken so many times in a row.
const NEW_KEY_ANSWERS = 20;
const NO_SPACE = 'spaces/AAAAAAAAAAA';
const MAX_BYTES = 32_000;
// The room of `{"text":""}`, and of the end of each line, two bytes of JSON.
const LINE = 100;

const MARKDOWN = { markupSyntax: 'MARKUP_SYNTAX_MARKDOWN' };
const CHAT_MARKUP = { markupSyntax: 'MARKUP_SYNTAX_CHAT' };

const WEBHOOK = {
  label: '[E2E] Google Chat webhook:',
  // Its default is the markup of Chat, where that of a new app is Markdown.
  markup: undefined,
  config: () => ({ webhookUrl: env.GOOGLE_CHAT_WEBHOOK_URL }),
  to: () => ({}),
};
const APP = {
  label: '[E2E] Google Chat app:',
  markup: CHAT_MARKUP,
  config: () => ({ serviceAccount: JSON.parse(env.GOOGLE_CHAT_SERVICE_ACCOUNT) }),
  to: () => ({ to: env.GOOGLE_CHAT_SPACE }),
};

// Reads the API itself, for what the transport does not.
const readChat = async (resource, account = env.GOOGLE_CHAT_SERVICE_ACCOUNT) => {
  const scopes = ['https://www.googleapis.com/auth/chat.bot'];
  const token = await createGoogleAuth({ serviceAccount: JSON.parse(account), scopes }).token();
  const headers = { Authorization: `Bearer ${token}` };
  const response = await fetch(`${API}/${resource}`, { headers });
  const json = await response.json();
  if (!response.ok) throw new Error(`Google Chat: ${json.error?.message ?? response.status}`);
  return json;
};

const send = async (way, fields, config = way.config()) => {
  const { fetch, answers } = captureAnswers();
  const transport = new GoogleChatTransport({ ...config, fetch });
  const message = createChannelMessage({ channel: 'google-chat', ...way.to(), ...fields });
  return { receipt: await transport.send(message), answer: answers.at(-1) };
};

// The message posted: read back by the app, and of a webhook its name and its
// thread.
const posted = async (way, fields) => {
  const { receipt, answer } = await send(way, fields);
  assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
  assert.equal(receipt.state, 'sent');
  assert.equal(receipt.messageId, answer.name);
  assert.match(receipt.messageId, /^spaces\/[^/]+\/messages\/./);
  return way === APP ? readChat(receipt.messageId) : answer;
};

const refused = async (way, fields, category, config) => {
  const { receipt } = await send(way, fields, config);
  assert.equal(receipt.successful, false);
  const told = receipt.errorMessages.join(', ');
  assert.equal(receipt.errors[0].category, category, told);
  assert.equal(receipt.retryable, false, told);
};

const pause = () => new Promise((resolve) => setTimeout(resolve, 1000));

// The mentions Chat read in a message; a webhook is told none.
const mentionsOf = ({ annotations = [] }) =>
  annotations.filter((annotation) => annotation.type === 'USER_MENTION');

const changed = (pattern, replacement) => {
  const webhookUrl = env.GOOGLE_CHAT_WEBHOOK_URL.replace(pattern, replacement);
  assert.notEqual(webhookUrl, env.GOOGLE_CHAT_WEBHOOK_URL, 'the URL is not that of a webhook');
  return { webhookUrl };
};

// Numbered lines, so that what is missing of a long text is told by its end.
const longest = (label) => {
  const mark = randomUUID().slice(0, 8);
  const lines = Math.floor((MAX_BYTES - LINE) / LINE);
  let text = `${label} ${lines} lines, the last is ${mark}.${lines - 1}`.padEnd(LINE - 2, ' ');
  for (let i = 1; i < lines; i++) text += `\n${`${mark}.${i};`.padEnd(LINE - 2, '.')}`;
  return text;
};

// The tests both ways share, each through its own.
const sharedCasesOf = (way) => [
  {
    title: 'should post a text in the markup of Chat',
    run: () =>
      posted(way, {
        text: `${way.label} *жирний*, _курсив_, <${LINK}|посилання>, 5 > 3 & "7", єҐ 🎉`,
        payload: way.markup,
      }),
  },
  {
    title: 'should post a text in Markdown when the payload says so',
    run: () =>
      posted(way, {
        text: `${way.label} **жирний**, *курсив*, [посилання](${LINK})`,
        payload: MARKDOWN,
      }),
  },
  {
    title: 'should notify nobody a text names, in either markup',
    run: async () => {
      const mentions = [
        ['<users/all>', way.markup],
        ['<chat-user data-user="users/all">', MARKDOWN],
      ];
      for (const [mention, payload] of mentions) {
        const message = await posted(way, { text: `${way.label} ${mention}, unasked.`, payload });
        assert.deepEqual(mentionsOf(message), [], mention);
      }
    },
  },
  {
    title: 'should post a picture and a button as a card after the text',
    run: async () => {
      const message = await posted(way, {
        text: `${way.label} a card.`,
        media: [{ url: PICTURE_URL, contentType: 'image/png', caption: 'The logo' }],
        buttons: [{ type: 'url', text: 'Open', url: LINK }],
      });
      if (way !== APP) return;
      const [picture, buttons] = message.cardsV2[0].card.sections[0].widgets;
      assert.equal(picture.image.altText, 'The logo');
      assert.equal(buttons.buttonList.buttons[0].onClick.openLink.url, LINK);
    },
  },
  {
    title: 'should post the card of a payload',
    run: () => {
      const invoice = { decoratedText: { topLabel: 'Total', text: '100 UAH' } };
      const card = { header: { title: 'Invoice 42' }, sections: [{ widgets: [invoice] }] };
      return posted(way, {
        text: `${way.label} a payload.`,
        payload: { cardsV2: [{ cardId: 'invoice', card }] },
      });
    },
  },
  {
    title: 'should reply in the thread of its key',
    run: async () => {
      const thread = randomUUID();
      const first = await posted(way, { text: `${way.label} a thread.`, thread });
      await pause();
      const reply = await posted(way, { text: `${way.label} a reply.`, thread });
      assert.ok(first.thread.name);
      assert.equal(reply.thread.name, first.thread.name);
    },
  },
  {
    title: 'should post the longest text',
    run: async () => {
      const text = longest(way.label);
      const message = await posted(way, { text, payload: way.markup });
      if (way === APP) assert.equal(message.text, text);
    },
  },
  {
    title: 'should tell a card Chat refuses as validation',
    run: () => {
      const card = { sections: [{ widgets: [{ nope: {} }] }] };
      return refused(way, { text: 'x', payload: { cardsV2: [{ card }] } }, 'validation');
    },
  },
];

const webhookCases = [
  ...sharedCasesOf(WEBHOOK),
  {
    title: 'should tell a space that is none as refused credentials',
    run: () => {
      const text = `${WEBHOOK.label} refused.`;
      return refused(WEBHOOK, { text }, 'auth', changed(/spaces\/[^/]+/, NO_SPACE));
    },
  },
];

const appCases = [
  ...sharedCasesOf(APP),
  {
    title: 'should notify the space a message names, in either markup',
    run: async () => {
      const everyone = { everyone: true };
      const text = `${APP.label} <users/all>, asked for.`;
      const chat = await posted(APP, { text, mentions: everyone, payload: CHAT_MARKUP });
      assert.equal(mentionsOf(chat).length, 1);
      await pause();
      const tag = `${APP.label} <chat-user data-user="users/all">, asked for.`;
      const markdown = await posted(APP, { text: tag, mentions: everyone, payload: MARKDOWN });
      assert.equal(mentionsOf(markdown).length, 1);
    },
  },
  {
    title: 'should keep the lines of a text in the markup of Chat, which Markdown joins',
    run: async () => {
      const text = `${APP.label} one line\nand another`;
      const chat = await posted(APP, { text, payload: CHAT_MARKUP });
      assert.equal(chat.text, text);
      await pause();
      const markdown = await posted(APP, { text, payload: MARKDOWN });
      assert.equal(markdown.text, text.replace('\n', ' '));
    },
  },
  {
    title: 'should post one message for two sends under one key',
    run: async () => {
      const idempotencyKey = randomUUID();
      const first = await posted(APP, { text: `${APP.label} once.`, idempotencyKey });
      await pause();
      const again = await posted(APP, { text: `${APP.label} twice.`, idempotencyKey });
      assert.equal(again.name, first.name);
      assert.equal(again.text, `${APP.label} once.`);
    },
  },
  {
    title: 'should refuse in verify() an account that is none',
    run: () => assert.rejects(new GoogleChatTransport(anotherKey()).verify()),
  },
];

// The account with a key that is not its own.
const anotherKey = () => {
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const { serviceAccount } = APP.config();
  const private_key = privateKey.export({ type: 'pkcs8', format: 'pem' });
  return { serviceAccount: { ...serviceAccount, private_key } };
};

// The key of the app, and the space it was added to, by its name.
const discover = async (say) => {
  let account = env.GOOGLE_CHAT_SERVICE_ACCOUNT;
  let answersNeeded = 1;
  if (!account) {
    say(APP_INTRO);
    account = await waitForKey(KEY_FILE, say);
    answersNeeded = NEW_KEY_ANSWERS;
  }
  let answers = 0;
  let reason = 'it was not added to it';
  const look = async () => {
    try {
      const { spaces = [] } = await readChat('spaces?pageSize=100', account);
      answers++;
      const space = spaces.find((found) => found.displayName === SPACE_NAME);
      return answers < answersNeeded ? undefined : space?.name;
    } catch (error) {
      // A new key, or an API just turned on, is refused for a minute.
      answers = 0;
      reason = error.message;
      return undefined;
    }
  };
  say(`Looking for the space ${SPACE_NAME} of the app…`);
  const space = await waitFor(look, 'no space', ADD_MILLISECONDS).catch(() => undefined);
  if (space === undefined) throw new Error(`The app is in no space ${SPACE_NAME}: ${reason}`);
  return { GOOGLE_CHAT_SERVICE_ACCOUNT: account, GOOGLE_CHAT_SPACE: space };
};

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
    config: WEBHOOK.config,
    refused: () => changed(/token=[^&]+/, 'token=invalid'),
    message: ({ text, buttons, media }) =>
      createChannelMessage({
        channel: 'google-chat',
        text,
        buttons: buttons?.filter((button) => button.type === 'url'),
        media,
      }),
    cases: webhookCases,
  },
  {
    id: 'google-chat-app',
    name: 'Google Chat app',
    subpath: 'google-chat',
    channel: 'google-chat',
    Transport: GoogleChatTransport,
    needs: ['GOOGLE_CHAT_SERVICE_ACCOUNT', 'GOOGLE_CHAT_SPACE'],
    found: ['GOOGLE_CHAT_SERVICE_ACCOUNT', 'GOOGLE_CHAT_SPACE'],
    discover,
    config: APP.config,
    refused: anotherKey,
    invalid: ({ text }) => createChannelMessage({ channel: 'google-chat', to: NO_SPACE, text }),
    message: ({ text, buttons, media }) =>
      createChannelMessage({
        channel: 'google-chat',
        ...APP.to(),
        text,
        buttons: buttons?.filter((button) => button.type === 'url'),
        media,
      }),
    cases: appCases,
  },
];

module.exports = { GOOGLE_CHAT_ROUTES };
