// Not ported: the live runs of ./slack: a bot in a channel of the person who
// runs it, and the incoming webhook of the same app and channel. A webhook
// answers `ok` alone, so the bot reads back what either has posted.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createChannelMessage, escapeSlackText } = require('../../../src/channels/index.js');
const { SlackTransport } = require('../../../src/slack/index.js');
const { PICTURE_URL, captureAnswers } = require('./capture.js');

const env = process.env;
const CHANNEL_NAME = 'mailer-e2e';
const LINK = 'https://mailerat.vercel.app/';
const READS = 6;
const READ_MILLISECONDS = 700;
// A text is marked with ` (<8 characters>)` to be found again.
const MARK_LENGTH = 11;
const READ_BACK = ['SLACK_BOT_TOKEN', 'SLACK_CHANNEL'];

// The app of the run. A manifest turns no incoming webhook on: a person does.
const MANIFEST = {
  display_information: { name: 'mailer e2e' },
  features: {
    app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: true },
    bot_user: { display_name: 'mailer e2e', always_online: false },
  },
  oauth_config: {
    scopes: {
      bot: [
        'chat:write',
        'chat:write.customize',
        'channels:read',
        'channels:join',
        'channels:history',
      ],
    },
  },
};
const NEW_APP = `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(MANIFEST))}`;

// Calls the Web API itself, for what the transport does not.
const callSlack = async (method, params = {}) => {
  const response = await fetch(`https://slack.com/api/${method}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.SLACK_BOT_TOKEN}` },
    body: new URLSearchParams(params),
  });
  if (response.status === 429) {
    const seconds = Number(response.headers.get('Retry-After') ?? 1);
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    return callSlack(method, params);
  }
  const answer = await response.json();
  if (!answer.ok) throw new Error(`Slack refused ${method}: ${answer.error}`);
  return answer;
};

const discover = async () => {
  const { channels } = await callSlack('conversations.list', {
    exclude_archived: 'true',
    limit: '1000',
  });
  const own = channels.find((channel) => channel.name === CHANNEL_NAME);
  if (own === undefined) throw new Error(`Slack has no public channel #${CHANNEL_NAME}: make it.`);
  await callSlack('conversations.join', { channel: own.id });
  const found = { SLACK_CHANNEL: own.id, SLACK_USER_ID: own.creator };
  // One the bot is not in, where Slack refuses it.
  const other = channels.find((channel) => channel !== own && !channel.is_member);
  if (other !== undefined) found.SLACK_OTHER_CHANNEL = other.id;
  return found;
};

const BOT = {
  label: '[E2E] Slack:',
  longest: 40_000,
  config: () => ({ botToken: env.SLACK_BOT_TOKEN }),
  to: () => ({ to: env.SLACK_CHANNEL }),
};
const WEBHOOK = {
  label: '[E2E] Slack webhook:',
  longest: 16_000,
  config: () => ({ webhookUrl: env.SLACK_WEBHOOK_URL }),
  to: () => ({}),
};

const send = async (way, fields) => {
  const { fetch, answers } = captureAnswers();
  const transport = new SlackTransport({ ...way.config(), fetch });
  const message = createChannelMessage({ channel: 'slack', ...way.to(), ...fields });
  return { receipt: await transport.send(message), answer: answers.at(-1) };
};

// The message of the channel, or of a thread of it, that holds a mark.
const readBack = async (mark, thread) => {
  for (let i = 0; i < READS; i++) {
    const { messages } =
      thread === undefined
        ? await callSlack('conversations.history', { channel: env.SLACK_CHANNEL, limit: '15' })
        : await callSlack('conversations.replies', { channel: env.SLACK_CHANNEL, ts: thread });
    const found = messages.find((message) => message.text.includes(mark));
    if (found !== undefined) return found;
    await new Promise((resolve) => setTimeout(resolve, READ_MILLISECONDS));
  }
  throw new Error(`#${CHANNEL_NAME} has no such message: does the webhook post elsewhere?`);
};

// What the channel holds of a message sent, its text marked to be found.
const posted = async (way, text, fields = {}) => {
  const mark = randomUUID().slice(0, 8);
  const { receipt, answer } = await send(way, { text: `${text} (${mark})`, ...fields });
  assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
  assert.equal(receipt.state, 'sent');
  const message = await readBack(mark, fields.thread);
  if (way === BOT) assert.equal(receipt.messageId, `${answer.channel}:${message.ts}`);
  else assert.match(receipt.messageId, /^webhook:./);
  return { ...message, text: message.text.replace(` (${mark})`, '') };
};

// A text of numbered lines, each of 100 characters with its end: Slack posts a
// long one as several messages, and what it drops is told by its numbers.
const numbered = (mark, length) => {
  let text = '';
  for (let i = 0; i < length / 100; i++) text += `${`${mark}.${i};`.padEnd(99, '.')}\n`;
  return text;
};

const missingOf = async (mark, length) => {
  let missing = [];
  for (let i = 0; i < READS; i++) {
    await new Promise((resolve) => setTimeout(resolve, READ_MILLISECONDS));
    const { messages } = await callSlack('conversations.history', {
      channel: env.SLACK_CHANNEL,
      limit: '15',
    });
    const whole = messages.map((message) => message.text).join('\n');
    missing = [];
    for (let line = 0; line < length / 100; line++) {
      if (!whole.includes(`${mark}.${line};`)) missing.push(line);
    }
    if (missing.length === 0) break;
  }
  return missing;
};

const refused = async (way, fields, { category, code }) => {
  const { receipt } = await send(way, fields);
  assert.equal(receipt.successful, false);
  const told = receipt.errorMessages.join(', ');
  assert.equal(receipt.errors[0].category, category, told);
  assert.equal(receipt.errors[0].code, code, told);
  assert.equal(receipt.retryable, false, told);
};

// The tests both ways share, each through its own.
const sharedCasesOf = (way) => [
  {
    title: 'should post mrkdwn with what it escaped as text',
    needs: READ_BACK,
    run: async () => {
      const text = `${way.label} *bold* ${escapeSlackText('5 < 6 & "7" <b>')} єҐ`;
      const message = await posted(way, text);
      assert.equal(message.text, text);
    },
  },
  {
    title: 'should notify nobody a text names, unless the message does',
    needs: [...READ_BACK, 'SLACK_USER_ID'],
    run: async () => {
      const mention = `<@${env.SLACK_USER_ID}>`;
      const quiet = await posted(way, `${way.label} <!channel> <!here> ${mention}, unasked.`);
      assert.ok(!/<[!@]/.test(quiet.text), quiet.text);
      const named = await posted(way, `${way.label} ${mention}, asked for.`, {
        mentions: { users: [env.SLACK_USER_ID] },
      });
      assert.ok(named.text.includes(mention), named.text);
    },
  },
  {
    title: 'should post a picture and buttons as blocks after the text',
    needs: READ_BACK,
    run: async () => {
      const { blocks } = await posted(way, `${way.label} blocks.`, {
        media: [{ url: PICTURE_URL, contentType: 'image/png', caption: 'The logo' }],
        buttons: [
          { type: 'url', text: 'Open', url: LINK },
          { type: 'reply', text: 'Confirm', id: 'confirm:42' },
        ],
      });
      assert.deepEqual(
        blocks.map((block) => block.type),
        ['section', 'image', 'actions'],
      );
      assert.equal(blocks[1].alt_text, 'The logo');
      assert.equal(blocks[2].elements[0].url, LINK);
      assert.equal(blocks[2].elements[1].value, 'confirm:42');
    },
  },
  {
    title: 'should post the blocks of a payload',
    needs: READ_BACK,
    run: async () => {
      const header = { type: 'header', text: { type: 'plain_text', text: 'Invoice 42' } };
      const { blocks } = await posted(way, `${way.label} a payload.`, {
        payload: { blocks: [header, { type: 'divider' }] },
      });
      assert.equal(blocks[0].text.text, 'Invoice 42');
      assert.equal(blocks[1].type, 'divider');
    },
  },
  {
    title: 'should reply in a thread',
    needs: READ_BACK,
    run: async () => {
      const { ts } = await posted(way, `${way.label} a thread.`);
      const reply = await posted(way, `${way.label} a reply.`, { thread: ts });
      assert.equal(reply.thread_ts, ts);
    },
  },
  {
    title: 'should post the longest text whole, and one beside a button',
    needs: READ_BACK,
    run: async () => {
      const mark = randomUUID().slice(0, 8);
      const { receipt } = await send(way, { text: numbered(mark, way.longest) });
      assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
      assert.deepEqual(await missingOf(mark, way.longest), []);
      const buttons = [{ type: 'url', text: 'Open', url: LINK }];
      const { blocks } = await posted(way, 'x'.repeat(3000 - MARK_LENGTH), { buttons });
      assert.equal(blocks[0].text.text.length, 3000);
    },
  },
  {
    title: 'should tell blocks Slack refuses as validation',
    run: () =>
      refused(
        way,
        { text: 'x', payload: { blocks: [{ type: 'nope' }] } },
        { category: 'validation', code: 'slack.invalid_blocks' },
      ),
  },
];

const botCases = [
  ...sharedCasesOf(BOT),
  {
    title: 'should post under the name of a payload',
    needs: READ_BACK,
    run: async () => {
      const message = await posted(BOT, `${BOT.label} another name.`, {
        payload: { username: 'Mailer Bot', icon_emoji: ':email:' },
      });
      assert.equal(message.username, 'Mailer Bot');
    },
  },
  {
    title: 'should write to a person by the id of the user',
    needs: ['SLACK_USER_ID'],
    run: async () => {
      const text = `${BOT.label} to you alone.`;
      const { receipt, answer } = await send(BOT, { to: env.SLACK_USER_ID, text });
      assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
      assert.equal(receipt.messageId, `${answer.channel}:${answer.ts}`);
      assert.match(answer.channel, /^D/);
    },
  },
  {
    title: 'should tell a channel the bot is not in as not-on-channel',
    needs: ['SLACK_OTHER_CHANNEL'],
    run: () =>
      refused(
        BOT,
        { to: env.SLACK_OTHER_CHANNEL, text: `${BOT.label} refused.` },
        { category: 'not-on-channel', code: 'slack.not_in_channel' },
      ),
  },
  {
    title: 'should refuse an invented token in verify()',
    run: async () => {
      const transport = new SlackTransport({ botToken: 'xoxb-0000000000-0000000000000-invalid' });
      await assert.rejects(transport.verify());
    },
  },
];

const SLACK_ROUTES = [
  {
    id: 'slack-bot',
    name: 'Slack',
    subpath: 'slack',
    channel: 'slack',
    Transport: SlackTransport,
    needs: ['SLACK_BOT_TOKEN', 'SLACK_CHANNEL'],
    intro: [
      `Make a public channel #${CHANNEL_NAME}, then the app: ${NEW_APP}`,
      'In it, Incoming Webhooks: turn them on, and add one to that channel.',
    ].join('\n'),
    help: { SLACK_BOT_TOKEN: 'the app, OAuth & Permissions: Bot User OAuth Token, xoxb-…' },
    found: ['SLACK_CHANNEL', 'SLACK_USER_ID', 'SLACK_OTHER_CHANNEL'],
    discover,
    config: BOT.config,
    refused: () => ({ botToken: 'xoxb-0000000000-0000000000000-invalid' }),
    message: (fields) => createChannelMessage({ channel: 'slack', ...BOT.to(), ...fields }),
    invalid: ({ text }) => createChannelMessage({ channel: 'slack', to: 'C00000000', text }),
    cases: botCases,
  },
  {
    id: 'slack-webhook',
    name: 'Slack webhook',
    subpath: 'slack',
    channel: 'slack',
    Transport: SlackTransport,
    needs: ['SLACK_WEBHOOK_URL'],
    help: { SLACK_WEBHOOK_URL: 'the app, Incoming Webhooks: Webhook URL, at the end of the page' },
    config: WEBHOOK.config,
    refused: () => ({ webhookUrl: 'https://hooks.slack.com/services/T000/B000/invalid' }),
    message: (fields) => createChannelMessage({ channel: 'slack', ...fields }),
    cases: sharedCasesOf(WEBHOOK),
  },
];

module.exports = { SLACK_ROUTES };
