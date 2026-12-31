// Not ported: the live runs of the Send API of ./meta: Messenger from a page,
// and Instagram from a professional account, to a person who wrote to them.
// What arrived is read back from the conversation.
const assert = require('node:assert/strict');
const { createChannelMessage } = require('../../../src/channels/index.js');
const { MetaTransport } = require('../../../src/meta/index.js');
const { audio, picture, video, waitFor } = require('./capture.js');
const { callGraph, isRefused, isWindowOpen } = require('./meta-graph.js');

const env = process.env;
const LINK = 'https://mailerat.vercel.app/';
const WRITE_MILLISECONDS = 1_800_000;
const READ_MILLISECONDS = 30_000;

// The accounts that send: the variables of each, how its token names it, and
// what its channel takes. Instagram is signed in by the unified login, the one
// Meta has for a new app: an account by its page is sent for the same way, by
// the id of the page, as Messenger is.
const ACCOUNTS = [
  {
    id: 'meta-messenger',
    name: 'Messenger',
    channel: 'messenger',
    prefix: 'MESSENGER',
    help: 'Messenger API settings of the app, 2. Generate access tokens, that of the page',
    ownOf: async (graph) => {
      // A token that may only send does not read its page: it is told of the
      // token, in a batch, whose body keeps the token out of a URL.
      const query = new URLSearchParams({ input_token: env.MESSENGER_ACCESS_TOKEN });
      const batch = [{ method: 'GET', relative_url: `debug_token?${query}` }];
      const [answer] = await graph('POST', '', { batch });
      const { profile_id: id } = JSON.parse(answer.body).data;
      return { id, whom: `the page, https://m.me/${id}` };
    },
    config: (pageId, accessToken) => ({ messenger: { pageId, accessToken } }),
    // Characters are counted, an emoji as one.
    longest: '🎉'.repeat(2000),
    canLink: true,
    replies: 2,
  },
  {
    id: 'meta-instagram',
    name: 'Instagram',
    channel: 'instagram',
    prefix: 'INSTAGRAM',
    help: 'API setup with Unified login of the app, 2. Generate access tokens',
    ownOf: async (graph) => {
      const { data } = await graph('GET', 'me/assigned_instagram_accounts?fields=id,username');
      if (data.length === 0) throw new Error('The token has no account of Instagram.');
      const [{ id, username }] = data;
      // Without it Meta opens no window for the app, whoever writes.
      await graph('POST', `${id}/subscribed_apps`, { subscribed_fields: ['messages'] });
      return { id, whom: `@${username}, https://ig.me/m/${username}` };
    },
    config: (accountId, accessToken) => ({ instagram: { accountId, accessToken } }),
    // A thousand characters, though Meta documents bytes.
    longest: '🎉'.repeat(1000),
    replies: 3,
  },
];

const routeOf = (account) => {
  const { name, channel, prefix, longest } = account;
  const token = `${prefix}_ACCESS_TOKEN`;
  const own = `${prefix}_ACCOUNT_ID`;
  const person = `${prefix}_TO`;
  const wrote = `${prefix}_WROTE_AT`;
  const found = [own, person, wrote];
  const label = `[E2E] ${name}:`;
  const graph = (method, path, body) => callGraph(method, path, env[token], { body });

  const stale = async () => {
    const names = [];
    if (env[token] && (await isRefused(env[token]))) names.push(token);
    if (!isWindowOpen(env[wrote])) names.push(person, wrote);
    return names;
  };

  // Waits for a person to write, whose id is known by their message alone.
  const discover = async (say) => {
    const { id, whom } = await account.ownOf(graph);
    say(`Write any message to ${whom}: the run waits for it.`);
    const fields = 'messages.limit(5){from,created_time}';
    const look = async () => {
      const place = `${id}/conversations?platform=${channel}&fields=${fields}`;
      const { data } = await graph('GET', place);
      for (const { messages } of data) {
        const last = messages?.data.find(({ from }) => from.id !== id);
        if (last !== undefined && isWindowOpen(last.created_time)) return last;
      }
      return undefined;
    };
    const { from, created_time: at } = await waitFor(look, 'Nobody wrote.', WRITE_MILLISECONDS);
    return { [own]: id, [person]: from.id, [wrote]: at };
  };

  const configOf = () => account.config(env[own], env[token]);
  const messageOf = (fields) => createChannelMessage({ channel, to: env[person], ...fields });

  // Sends a message, and reads it back from the conversation.
  const arrived = async (fields) => {
    const receipt = await new MetaTransport(configOf()).send(messageOf(fields));
    assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
    const place = `${encodeURIComponent(receipt.messageId)}?fields=message,attachments,is_unsupported`;
    const look = async () => graph('GET', place).catch(() => undefined);
    return waitFor(look, `${name} has no such message.`, READ_MILLISECONDS);
  };

  const refusalOf = async (fields, config = configOf()) => {
    const receipt = await new MetaTransport(config).send(messageOf(fields));
    assert.equal(receipt.successful, false);
    const told = receipt.errorMessages.join(', ');
    assert.equal(receipt.retryable, false, told);
    return { ...receipt.errors[0], told };
  };

  // Uploads a medium to Meta, and gives its id.
  const upload = async ({ content, contentType, filename }) => {
    const [kind] = contentType.split('/');
    const type = kind === 'text' ? 'file' : kind;
    const form = new FormData();
    form.set('platform', channel);
    form.set('message', JSON.stringify({ attachment: { type, payload: { is_reusable: true } } }));
    form.set('filedata', new Blob([content], { type: contentType }), filename);
    const { attachment_id: id } = await graph('POST', `${env[own]}/message_attachments`, form);
    return { id, contentType };
  };

  const media = { picture, video, audio };
  if (channel === 'messenger') {
    const content = Buffer.from('Рахунок №42\n');
    media.document = () => ({ content, contentType: 'text/plain', filename: 'invoice.txt' });
  }

  const cases = [
    {
      title: 'should be read back as it was sent',
      run: async () => {
        const text = `${label} Рахунок №42 <b>&</b> 🎉`;
        const { message } = await arrived({ text, metadata: { correlationId: 'mailer-e2e' } });
        assert.equal(message, text);
      },
    },
    {
      title: 'should send the longest text',
      run: async () => {
        const { message } = await arrived({ text: longest });
        assert.equal(message.length, longest.length);
      },
    },
    {
      title: 'should send buttons that reply',
      run: async () => {
        const buttons = ['Так', 'Ні', 'Пізніше'].slice(0, account.replies).map((text, index) => ({
          type: 'reply',
          id: `answer:${index}`,
          text,
        }));
        if (account.canLink) buttons.push({ type: 'url', text: 'mailerat.vercel.app', url: LINK });
        await arrived({ text: `${label} buttons.`, buttons });
      },
    },
    ...Object.entries(media).map(([kind, make]) => ({
      title: `should send a medium uploaded before: ${kind}`,
      run: async () => {
        const answer = await arrived({ media: [await upload(make())] });
        // An audio of Instagram is a voice message, which its API does not read.
        if (channel === 'instagram' && kind === 'audio') assert.equal(answer.is_unsupported, true);
        else assert.equal(answer.attachments?.data.length, 1);
      },
    })),
    {
      title: 'should tell an attachment that is not there as a message to correct',
      run: async () => {
        const medium = { url: `${LINK}none.png`, contentType: 'image/png' };
        const { category, told } = await refusalOf({ media: [medium] });
        assert.equal(category, 'validation', told);
      },
    },
    {
      title: 'should tell an account that is not of the token as a configuration',
      run: async () => {
        const config = account.config('100000000000001', env[token]);
        const { category, told } = await refusalOf({ text: label }, config);
        assert.equal(category, 'configuration', told);
      },
    },
  ];

  return {
    id: account.id,
    name,
    subpath: 'meta',
    channel,
    Transport: MetaTransport,
    needs: [token, ...found],
    found,
    help: { [token]: account.help },
    stale,
    discover,
    config: configOf,
    refused: () => account.config(env[own], 'EAAGinvalid'),
    message: ({ text, buttons, media: sent }) => {
      if (sent !== undefined) return messageOf({ media: sent });
      return messageOf({ text, buttons: account.canLink ? buttons : undefined });
    },
    // A person is an id of the account: another's is nobody's.
    invalid: ({ text }) => messageOf({ to: '100000000000001', text }),
    cases,
  };
};

module.exports = { SEND_ROUTES: ACCOUNTS.map(routeOf) };
