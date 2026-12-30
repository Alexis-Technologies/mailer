// Not ported: the live run of ./telegram: a bot of BotFather writing to the
// person who runs it.
const assert = require('node:assert/strict');
const { createChannelMessage, escapeTelegramHtml } = require('../../../src/channels/index.js');
const { TelegramTransport } = require('../../../src/telegram/index.js');
const { PICTURE_URL, animation, audio, captureAnswers, picture, video } = require('./capture.js');

const env = process.env;
const LABEL = '[E2E] Telegram:';
const FIND_MILLISECONDS = 300_000;
const POLL_SECONDS = 25;
const PAUSE_MILLISECONDS = 2000;

// Calls the Bot API itself, for what the transport does not: the token is in
// the URL, so no error of fetch is passed on.
const callBot = async (method, params = {}) => {
  let answer;
  try {
    const response = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/${method}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      },
    );
    answer = await response.json();
  } catch {
    throw new Error(`Telegram did not answer ${method}.`);
  }
  if (!answer.ok) throw new Error(`Telegram refused ${method}: ${answer.description}`);
  return answer.result;
};

// Whether a group has its topics on: asked anew, as an update tells how the
// group was then, and a group that became a supergroup has another id.
const isForum = async (id) => {
  try {
    const chat = await callBot('getChat', { chat_id: id });
    return chat.is_forum === true;
  } catch {
    return false;
  }
};

// The chat of the person who pressed Start, and the forum the bot is in, from
// the updates of the bot.
const chatsOf = async (updates) => {
  const chats = {};
  const groups = new Set();
  for (const update of updates) {
    const chat = (update.message ?? update.my_chat_member)?.chat;
    if (chat?.type === 'private') chats.TELEGRAM_CHAT_ID = String(chat.id);
    else if (chat !== undefined) groups.add(chat.id);
  }
  for (const id of groups) {
    if (await isForum(id)) chats.TELEGRAM_FORUM_CHAT_ID = String(id);
  }
  return chats;
};

const discover = async (say) => {
  const allowed = { allowed_updates: ['message', 'my_chat_member'] };
  // The forum alone is left to find: a look, not a wait.
  if (env.TELEGRAM_CHAT_ID) return chatsOf(await callBot('getUpdates', allowed));
  const bot = await callBot('getMe');
  say(`Open https://t.me/${bot.username} and press Start (or write it anything).`);
  const deadline = Date.now() + FIND_MILLISECONDS;
  while (Date.now() < deadline) {
    const chats = await chatsOf(await callBot('getUpdates', { timeout: POLL_SECONDS, ...allowed }));
    if (chats.TELEGRAM_CHAT_ID !== undefined) return chats;
    // Updates of a group alone are answered at once, again and again.
    await new Promise((resolve) => setTimeout(resolve, PAUSE_MILLISECONDS));
  }
  throw new Error(`Nobody wrote to @${bot.username}.`);
};

const send = async (fields, config = {}) => {
  const { fetch, answers } = captureAnswers();
  const transport = new TelegramTransport({
    botToken: env.TELEGRAM_BOT_TOKEN,
    fetch,
    ...config,
  });
  const message = createChannelMessage({
    channel: 'telegram',
    to: env.TELEGRAM_CHAT_ID,
    ...fields,
  });
  const receipt = await transport.send(message);
  return { receipt, result: answers.at(-1)?.result };
};

// What Telegram made of a message it took, whose id the receipt has.
const sent = async (fields, config) => {
  const { receipt, result } = await send(fields, config);
  assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
  assert.equal(receipt.state, 'sent');
  const first = Array.isArray(result) ? result[0] : result;
  assert.equal(receipt.messageId, `${first.chat.id}:${first.message_id}`);
  return result;
};

const refused = async (fields, config, { category, code }) => {
  const { receipt } = await send(fields, config);
  assert.equal(receipt.successful, false);
  const error = receipt.errors[0];
  const told = receipt.errorMessages.join(', ');
  assert.equal(error.category, category, told);
  assert.equal(error.code, code, told);
  assert.equal(receipt.retryable, false, told);
};

const cases = [
  {
    title: 'should send HTML with what it escaped as text',
    run: async () => {
      const name = '5 < 6 & "7" <b>';
      const result = await sent(
        { text: `${LABEL} <i>${escapeTelegramHtml(name)}</i>` },
        { parseMode: 'HTML' },
      );
      assert.equal(result.text, `${LABEL} ${name}`);
      assert.equal(result.entities.at(-1).type, 'italic');
      assert.equal(result.entities.at(-1).length, name.length);
    },
  },
  {
    title: 'should send MarkdownV2',
    run: async () => {
      const result = await sent({ text: '*bold* 1\\.5' }, { parseMode: 'MarkdownV2' });
      assert.equal(result.text, 'bold 1.5');
      assert.equal(result.entities[0].type, 'bold');
    },
  },
  {
    title: 'should send markup as plain text without parseMode',
    run: async () => {
      const text = `${LABEL} <b>*not bold*</b>`;
      const result = await sent({ text });
      assert.equal(result.text, text);
      assert.equal(result.entities, undefined);
    },
  },
  {
    title: 'should send a link and a callback as an inline keyboard',
    run: async () => {
      const result = await sent({
        text: `${LABEL} a link and a callback.`,
        buttons: [
          { type: 'url', text: 'Open', url: 'https://mailerat.vercel.app/' },
          { type: 'reply', text: 'Confirm', id: 'confirm:42' },
        ],
      });
      assert.deepEqual(result.reply_markup.inline_keyboard, [
        [{ text: 'Open', url: 'https://mailerat.vercel.app/' }],
        [{ text: 'Confirm', callback_data: 'confirm:42' }],
      ]);
    },
  },
  {
    title: 'should send a photo of bytes, and again under its file_id',
    run: async () => {
      const text = `${LABEL} a photo of bytes.`;
      const result = await sent({ text, media: [picture()] });
      assert.equal(result.caption, text);
      const id = result.photo.at(-1).file_id;
      const again = await sent({ media: [{ id, contentType: 'image/png' }] });
      assert.equal(again.photo.at(-1).file_unique_id, result.photo.at(-1).file_unique_id);
    },
  },
  {
    title: 'should send an animation, a video and an audio by their methods',
    run: async () => {
      const gif = await sent({ text: `${LABEL} an animation.`, media: [animation()] });
      assert.ok(gif.animation);
      const clip = await sent({ text: `${LABEL} a video.`, media: [video()] });
      assert.ok(clip.video);
      const tone = await sent({ text: `${LABEL} an audio.`, media: [audio()] });
      assert.ok(tone.audio);
    },
  },
  {
    title: 'should send a document under its name',
    run: async () => {
      const content = Buffer.from('Рахунок №42\n');
      const filename = 'рахунок 42.txt';
      const result = await sent({
        text: `${LABEL} a document.`,
        media: [{ content, contentType: 'text/plain', filename }],
      });
      assert.equal(result.document.file_name, filename);
      assert.equal(result.document.file_size, content.length);
    },
  },
  {
    title: 'should send an album of bytes and a URL',
    run: async () => {
      const text = `${LABEL} an album.`;
      const media = [
        picture(),
        { url: PICTURE_URL, contentType: 'image/png', caption: 'the second' },
        video(),
      ];
      const result = await sent({ text, media });
      assert.equal(result.length, 3);
      assert.equal(result[0].caption, text);
      assert.equal(result[1].caption, 'the second');
      assert.ok(result[2].video);
    },
  },
  {
    title: 'should pass the fields of a payload, and a low priority',
    run: async () => {
      const first = await sent({ text: `${LABEL} a message to reply to.`, priority: 'low' });
      const result = await sent({
        text: `${LABEL} a reply, protected: https://mailerat.vercel.app/`,
        payload: {
          reply_parameters: { message_id: first.message_id },
          link_preview_options: { is_disabled: true },
          protect_content: true,
        },
      });
      assert.equal(result.reply_to_message.message_id, first.message_id);
      assert.equal(result.link_preview_options.is_disabled, true);
      assert.equal(result.has_protected_content, true);
    },
  },
  {
    title: 'should send the longest text, and tell one longer as validation',
    run: async () => {
      const result = await sent({ text: 'x'.repeat(4096) });
      assert.equal(result.text.length, 4096);
      const invalid = { category: 'validation', code: 'telegram.invalid' };
      await refused({ text: 'x'.repeat(4097) }, { parseMode: 'HTML' }, invalid);
    },
  },
  {
    title: 'should tell markup, a picture and a topic it refuses as validation',
    run: async () => {
      const invalid = { category: 'validation', code: 'telegram.invalid' };
      await refused({ text: '<b>not closed' }, { parseMode: 'HTML' }, invalid);
      const missing = { url: 'https://mailerat.vercel.app/none.png', contentType: 'image/png' };
      await refused({ media: [missing] }, {}, invalid);
      const text = `${LABEL} into no topic.`;
      const unknown = { category: 'validation', code: 'telegram.bad_request' };
      await refused({ text, thread: '999999999' }, {}, unknown);
    },
  },
  {
    title: 'should tell a bot as an invalid recipient',
    run: async () => {
      const self = env.TELEGRAM_BOT_TOKEN.split(':')[0];
      await refused(
        { to: self, text: 'to itself' },
        {},
        { category: 'invalid-recipient', code: 'telegram.bot_recipient' },
      );
    },
  },
  {
    title: 'should refuse an invented token in verify()',
    run: async () => {
      const transport = new TelegramTransport({ botToken: `123456789:${'A'.repeat(35)}` });
      await assert.rejects(transport.verify());
    },
  },
  {
    title: 'should send into a topic of a forum',
    needs: ['TELEGRAM_FORUM_CHAT_ID'],
    run: async () => {
      const chat = env.TELEGRAM_FORUM_CHAT_ID;
      const topic = await callBot('createForumTopic', { chat_id: chat, name: 'mailer e2e' });
      const thread = topic.message_thread_id;
      const result = await sent({
        to: chat,
        thread: String(thread),
        text: `${LABEL} into a topic.`,
      });
      assert.equal(result.message_thread_id, thread);
      await callBot('deleteForumTopic', { chat_id: chat, message_thread_id: thread });
    },
  },
];

const TELEGRAM_ROUTES = [
  {
    id: 'telegram',
    name: 'Telegram',
    subpath: 'telegram',
    channel: 'telegram',
    Transport: TelegramTransport,
    needs: ['TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID'],
    help: { TELEGRAM_BOT_TOKEN: 'the token @BotFather gives after /newbot' },
    found: ['TELEGRAM_CHAT_ID', 'TELEGRAM_FORUM_CHAT_ID'],
    discover,
    config: () => ({ botToken: env.TELEGRAM_BOT_TOKEN, parseMode: 'HTML' }),
    refused: () => ({ botToken: `123456789:${'A'.repeat(35)}` }),
    message: (fields) =>
      createChannelMessage({ channel: 'telegram', to: env.TELEGRAM_CHAT_ID, ...fields }),
    // A chat no bot is in: refused, nothing sent.
    invalid: ({ text }) => createChannelMessage({ channel: 'telegram', to: 1, text }),
    cases,
  },
];

module.exports = { TELEGRAM_ROUTES };
