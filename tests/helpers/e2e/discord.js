// Not ported: the live runs of ./discord: a bot in a server of the person who
// runs it, and a webhook of the channel it makes there for itself.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createChannelMessage, escapeDiscordMarkdown } = require('../../../src/channels/index.js');
const { DiscordTransport } = require('../../../src/discord/index.js');
const { animation, audio, captureAnswers, picture, video, waitFor } = require('./capture.js');

const env = process.env;
const API = 'https://discord.com/api/v10';
const CHANNEL_NAME = 'mailer-e2e';
const SUPPRESS_NOTIFICATIONS = 1 << 12;
const LINK = 'https://mailerat.vercel.app/';
const VIEW_CHANNEL = 1n << 10n;
// What the bot writes with in its channel: to see it, to send, embeds, files
// and the history, and to mention everyone, which a message must not do unasked.
const WRITE = VIEW_CHANNEL | (1n << 11n) | (1n << 14n) | (1n << 15n) | (1n << 16n) | (1n << 17n);
// And what it makes for the run: the channel, a webhook, threads.
const PERMISSIONS = WRITE | (1n << 4n) | (1n << 29n) | (1n << 34n) | (1n << 35n) | (1n << 38n);

// Calls the API of Discord itself, for what the transport does not, again once
// a 429 says it may.
const callDiscord = async (method, path, body) => {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      'Content-Type': 'application/json',
      'User-Agent': `DiscordBot (${LINK}, 2.0)`,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 204) return undefined;
  const answer = await response.json();
  if (response.status === 429) {
    await new Promise((resolve) => setTimeout(resolve, answer.retry_after * 1000));
    return callDiscord(method, path, body);
  }
  if (!response.ok) throw new Error(`Discord refused ${method} ${path}: ${answer.message}`);
  return answer;
};

// The channel of the run, which the bot and those who run the server see alone.
const channelOf = async (guildId, botId) => {
  const channels = await callDiscord('GET', `/guilds/${guildId}/channels`);
  const existing = channels.find((channel) => channel.name === CHANNEL_NAME);
  if (existing !== undefined) return existing;
  return callDiscord('POST', `/guilds/${guildId}/channels`, {
    name: CHANNEL_NAME,
    type: 0,
    permission_overwrites: [
      { id: guildId, type: 0, deny: String(VIEW_CHANNEL) },
      { id: botId, type: 1, allow: String(WRITE) },
    ],
  });
};

const discover = async (say) => {
  const bot = await callDiscord('GET', '/users/@me');
  const application = await callDiscord('GET', '/applications/@me');
  const invite = new URL('https://discord.com/oauth2/authorize');
  invite.searchParams.set('client_id', application.id);
  invite.searchParams.set('scope', 'bot');
  invite.searchParams.set('permissions', String(PERMISSIONS));
  const guildOf = async () => (await callDiscord('GET', '/users/@me/guilds'))[0];
  let guild = await guildOf();
  if (guild === undefined) {
    say(`Open ${invite} and add the bot to a server of yours.`);
    guild = await waitFor(guildOf, 'The bot was added to no server.');
  }
  const { owner_id: owner } = await callDiscord('GET', `/guilds/${guild.id}`);
  const channel = await channelOf(guild.id, bot.id);
  const webhook = await callDiscord('POST', `/channels/${channel.id}/webhooks`, {
    name: 'mailer e2e',
  });
  return {
    DISCORD_CHANNEL_ID: channel.id,
    DISCORD_USER_ID: owner,
    DISCORD_WEBHOOK_URL: `https://discord.com/api/webhooks/${webhook.id}/${webhook.token}`,
  };
};

// The two ways in: the bot, which writes to its channel, and the webhook,
// which has one of its own.
const BOT = {
  label: '[E2E] Discord:',
  config: () => ({ botToken: env.DISCORD_BOT_TOKEN }),
  to: () => ({ to: env.DISCORD_CHANNEL_ID }),
  invalidForm: 'discord.50035',
};
const WEBHOOK = {
  label: '[E2E] Discord webhook:',
  config: () => ({ webhookUrl: env.DISCORD_WEBHOOK_URL }),
  to: () => ({}),
  // It names the field alone, `{"embeds": ["0"]}`, without a code.
  invalidForm: 'discord.http_400',
};

const send = async (way, fields, config = {}) => {
  const { fetch, answers } = captureAnswers();
  const transport = new DiscordTransport({ ...way.config(), fetch, ...config });
  const message = createChannelMessage({ channel: 'discord', ...way.to(), ...fields });
  return { receipt: await transport.send(message), answer: answers.at(-1) };
};

// What Discord made of a message it took, whose id the receipt has.
const sent = async (way, fields, config) => {
  const { receipt, answer } = await send(way, fields, config);
  assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
  assert.equal(receipt.state, 'sent');
  assert.equal(receipt.messageId, answer.id);
  return answer;
};

// A thread of the channel, there for one test.
const inThread = async (run) => {
  const thread = await callDiscord('POST', `/channels/${env.DISCORD_CHANNEL_ID}/threads`, {
    name: 'mailer e2e',
    type: 11,
    auto_archive_duration: 60,
  });
  try {
    await run(thread.id);
  } finally {
    await callDiscord('DELETE', `/channels/${thread.id}`);
  }
};

// The tests both ways share, each through its own.
const sharedCasesOf = (way) => [
  {
    title: 'should send the text as it is, escaped Markdown too',
    run: async () => {
      const text = `${way.label} **bold** ${escapeDiscordMarkdown('*not* _italic_ `code`')} єҐ 🎉`;
      const answer = await sent(way, { text });
      assert.equal(answer.content, text);
    },
  },
  {
    title: 'should notify nobody a text names, unless the message does',
    needs: ['DISCORD_USER_ID'],
    run: async () => {
      const user = env.DISCORD_USER_ID;
      const quiet = await sent(way, { text: `${way.label} @everyone and @here, unasked.` });
      assert.equal(quiet.mention_everyone, false);
      const named = await sent(way, {
        text: `${way.label} <@${user}>, asked for.`,
        mentions: { users: [user] },
      });
      assert.deepEqual(
        named.mentions.map((mention) => mention.id),
        [user],
      );
    },
  },
  {
    title: 'should send files of bytes with their captions',
    run: async () => {
      const text = `${way.label} files.`;
      const document = {
        content: Buffer.from('Рахунок №42\n'),
        contentType: 'text/plain',
        filename: 'invoice-42.txt',
      };
      const image = { ...picture(), caption: 'Логотип mailer' };
      const answer = await sent(way, {
        text,
        media: [image, animation(), video(), audio(), document],
      });
      assert.equal(answer.content, text);
      assert.equal(answer.attachments.length, 5);
      const [first] = answer.attachments;
      assert.equal(first.filename, 'picture.png');
      assert.equal(first.description, 'Логотип mailer');
      assert.equal(first.width, 240);
      assert.equal(answer.attachments[4].size, document.content.length);
    },
  },
  {
    title: 'should send the embeds of a payload, and a low priority',
    run: async () => {
      const answer = await sent(way, {
        text: `${way.label} an embed, without a sound.`,
        priority: 'low',
        payload: { embeds: [{ title: 'Invoice 42', url: LINK, color: 0x0d6b63 }] },
      });
      assert.equal(answer.embeds[0].title, 'Invoice 42');
      assert.equal(answer.flags & SUPPRESS_NOTIFICATIONS, SUPPRESS_NOTIFICATIONS);
    },
  },
  {
    title: 'should send into a thread',
    needs: ['DISCORD_BOT_TOKEN', 'DISCORD_CHANNEL_ID'],
    run: () =>
      inThread(async (thread) => {
        const answer = await sent(way, { text: `${way.label} into a thread.`, thread });
        assert.equal(answer.channel_id, thread);
      }),
  },
  {
    title: 'should send the longest text, and tell an embed Discord refuses as validation',
    run: async () => {
      // Characters are counted, an emoji as one.
      const answer = await sent(way, { text: '🎉'.repeat(2000) });
      assert.equal([...answer.content].length, 2000);
      const { receipt } = await send(way, { payload: { embeds: [{ title: 'x'.repeat(300) }] } });
      assert.equal(receipt.successful, false);
      assert.equal(receipt.errors[0].category, 'validation', receipt.errorMessages.join(', '));
      assert.equal(receipt.errors[0].code, way.invalidForm);
      assert.equal(receipt.retryable, false);
    },
  },
  {
    title: 'should wait for the bucket of its route rather than meet a 429',
    run: async () => {
      const { fetch, answers } = captureAnswers();
      const transport = new DiscordTransport({ ...way.config(), fetch, concurrency: 1 });
      const batch = Array.from({ length: 7 }, (_, index) =>
        createChannelMessage({
          channel: 'discord',
          ...way.to(),
          text: `${way.label} ${index + 1} of 7 in a row.`,
        }),
      );
      for await (const receipt of transport.sendMany(batch)) {
        assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
      }
      const limited = answers.filter((answer) => answer.retry_after !== undefined);
      assert.equal(limited.length, 0, 'a 429 came');
    },
  },
];

const botCases = [
  ...sharedCasesOf(BOT),
  {
    title: 'should send links and replies in rows of five',
    run: async () => {
      const buttons = [{ type: 'url', text: 'Open', url: LINK }];
      for (let i = 1; i <= 5; i++) buttons.push({ type: 'reply', text: `No. ${i}`, id: `no:${i}` });
      const { components } = await sent(BOT, { text: `${BOT.label} six buttons.`, buttons });
      assert.deepEqual(
        components.map((row) => row.components.length),
        [5, 1],
      );
      assert.equal(components[0].components[0].url, LINK);
      assert.equal(components[1].components[0].custom_id, 'no:5');
    },
  },
  {
    title: 'should create one message of an idempotencyKey sent twice',
    run: async () => {
      const fields = { text: `${BOT.label} once.`, idempotencyKey: randomUUID() };
      const first = await sent(BOT, fields);
      const again = await sent(BOT, fields);
      assert.equal(again.id, first.id);
    },
  },
];

const webhookCases = [
  ...sharedCasesOf(WEBHOOK),
  {
    title: 'should send a link button, under the name of a payload',
    run: async () => {
      const answer = await sent(WEBHOOK, {
        text: `${WEBHOOK.label} a link.`,
        buttons: [{ type: 'url', text: 'Open', url: LINK }],
        payload: { username: 'Mailer Bot' },
      });
      assert.equal(answer.components[0].components[0].url, LINK);
      assert.equal(answer.author.username, 'Mailer Bot');
    },
  },
];

const DISCORD_ROUTES = [
  {
    id: 'discord-bot',
    name: 'Discord',
    subpath: 'discord',
    channel: 'discord',
    Transport: DiscordTransport,
    needs: ['DISCORD_BOT_TOKEN', 'DISCORD_CHANNEL_ID'],
    help: {
      DISCORD_BOT_TOKEN: 'discord.com/developers/applications: your application, Bot, Reset Token',
    },
    found: ['DISCORD_CHANNEL_ID', 'DISCORD_USER_ID', 'DISCORD_WEBHOOK_URL'],
    discover,
    config: BOT.config,
    refused: () => ({ botToken: 'MTAwMDAwMDAwMDAwMDAwMDAw.invalid.invalid' }),
    message: (fields) => createChannelMessage({ channel: 'discord', ...BOT.to(), ...fields }),
    invalid: ({ text }) => createChannelMessage({ channel: 'discord', to: '1', text }),
    cases: botCases,
  },
  {
    id: 'discord-webhook',
    name: 'Discord webhook',
    subpath: 'discord',
    channel: 'discord',
    Transport: DiscordTransport,
    needs: ['DISCORD_WEBHOOK_URL'],
    help: { DISCORD_WEBHOOK_URL: 'pnpm test:live discord-bot makes one' },
    config: WEBHOOK.config,
    refused: () => ({ webhookUrl: 'https://discord.com/api/webhooks/1/invalid' }),
    message: (fields) => createChannelMessage({ channel: 'discord', ...fields }),
    cases: webhookCases,
  },
];

module.exports = { DISCORD_ROUTES };
