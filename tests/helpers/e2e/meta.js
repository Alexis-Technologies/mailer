// Not ported: the live runs of ./meta: WhatsApp from the test number every app
// of Meta has, to the phone of the person who runs them, by the token and the
// id its console gives.
const assert = require('node:assert/strict');
const { createChannelMessage, isE164 } = require('../../../src/channels/index.js');
const { MetaTransport } = require('../../../src/meta/index.js');
const { audio, captureAnswers, picture, video } = require('./capture.js');

const env = process.env;
const GRAPH = 'https://graph.facebook.com/v27.0';
const LABEL = '[E2E] WhatsApp:';
const MAX_TEXT = 4096;
// The window of a person's last message is 24 hours.
const WINDOW_MILLISECONDS = 23 * 60 * 60_000;

const callGraph = async (method, path, token, body) => {
  const isForm = body instanceof FormData;
  const response = await fetch(`${GRAPH}/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined && !isForm && { 'Content-Type': 'application/json' }),
    },
    body: body === undefined || isForm ? body : JSON.stringify(body),
  });
  const json = await response.json().catch(() => ({}));
  if (response.ok) return json;
  const { message = `HTTP ${response.status}`, code } = json.error ?? {};
  throw Object.assign(new Error(`Meta: ${message}`), { code });
};

// Whether Meta refuses a token: those of its console run out within a day.
const isRefused = async (token) => {
  try {
    await callGraph('GET', 'me?fields=id', token);
    return false;
  } catch (error) {
    if (error.code === 190) return true;
    throw error;
  }
};

const whatsapp = (method, path, body) => callGraph(method, path, env.WHATSAPP_ACCESS_TOKEN, body);

const stale = async () => {
  const names = [];
  if (env.WHATSAPP_TO && !isE164(env.WHATSAPP_TO)) names.push('WHATSAPP_TO');
  if (env.WHATSAPP_ACCESS_TOKEN && (await isRefused(env.WHATSAPP_ACCESS_TOKEN))) {
    names.push('WHATSAPP_ACCESS_TOKEN');
  }
  if (Date.now() - Date.parse(env.WHATSAPP_WROTE_AT) > WINDOW_MILLISECONDS) {
    names.push('WHATSAPP_WROTE_AT');
  }
  return names;
};

const discover = async (say, confirm) => {
  const number = env.WHATSAPP_PHONE_NUMBER_ID;
  const { display_phone_number: from } = await whatsapp(
    'GET',
    `${number}?fields=display_phone_number`,
  );
  const request = `Write any message to ${from} from the WhatsApp of ${env.WHATSAPP_TO}`;
  if (confirm === undefined) throw new Error(`${request}, then run it in a terminal.`);
  say('WhatsApp takes a text for 24 hours after the last message of a person.');
  await confirm(`${request}, then press Enter: `);
  return { WHATSAPP_WROTE_AT: new Date().toISOString() };
};

const configOf = () => ({
  accessToken: env.WHATSAPP_ACCESS_TOKEN,
  whatsapp: { phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID },
});
const messageOf = (fields) =>
  createChannelMessage({ channel: 'whatsapp', to: env.WHATSAPP_TO, ...fields });

const sent = async (fields) => {
  const { fetch, answers } = captureAnswers();
  const receipt = await new MetaTransport({ ...configOf(), fetch }).send(messageOf(fields));
  assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
  assert.match(receipt.messageId, /^wamid\./);
  return { receipt, answer: answers.at(-1) };
};

const refusalOf = async (fields, config = configOf()) => {
  const receipt = await new MetaTransport(config).send(messageOf(fields));
  assert.equal(receipt.successful, false);
  const told = receipt.errorMessages.join(', ');
  assert.equal(receipt.retryable, false, told);
  return { ...receipt.errors[0], told };
};

// Uploads a medium to WhatsApp, and gives its id.
const upload = async ({ content, contentType, filename }) => {
  const form = new FormData();
  form.set('messaging_product', 'whatsapp');
  form.set('file', new Blob([content], { type: contentType }), filename);
  const { id } = await whatsapp('POST', `${env.WHATSAPP_PHONE_NUMBER_ID}/media`, form);
  return { id, contentType };
};

const CASES = [
  {
    title: 'should send the template every account has',
    run: async () => {
      const { answer } = await sent({ template: { name: 'hello_world', language: 'en_US' } });
      assert.ok(answer.contacts[0].wa_id);
    },
  },
  {
    title: 'should send a template with its parameters',
    run: async () => {
      const parameters = ['Олена', '№42', 'завтра'].map((text) => ({ type: 'text', text }));
      const template = {
        name: 'jaspers_market_order_confirmation_v1',
        language: 'en_US',
        components: [{ type: 'body', parameters }],
      };
      await sent({ template });
    },
  },
  {
    title: 'should send the longest text, an emoji counted as one character',
    run: async () => {
      const start = `${LABEL} the longest text. `;
      const text = start + '🎉'.repeat(MAX_TEXT - start.length);
      await sent({ text, metadata: { correlationId: 'mailer-e2e' } });
    },
  },
  {
    title: 'should send three buttons that reply',
    run: async () => {
      const buttons = ['Так', 'Ні', 'Пізніше'].map((text, index) => ({
        type: 'reply',
        id: `answer:${index}`,
        text,
      }));
      await sent({ text: `${LABEL} three buttons.`, buttons });
    },
  },
  ...Object.entries({ picture, video, audio }).map(([name, make]) => ({
    title: `should send a medium uploaded before: ${name}`,
    run: async () => {
      const medium = await upload(make());
      const text = name === 'audio' ? undefined : `${LABEL} ${name} by its id.`;
      await sent({ text, media: [medium] });
    },
  })),
  {
    title: 'should send a document with its name',
    run: async () => {
      const content = Buffer.from('Рахунок №42\n');
      const medium = await upload({ content, contentType: 'text/plain', filename: 'invoice.txt' });
      const text = `${LABEL} a document, invoice-42.txt.`;
      await sent({ text, media: [{ ...medium, filename: 'invoice-42.txt' }] });
    },
  },
  {
    title: 'should reply to a message through the payload',
    run: async () => {
      const { receipt } = await sent({ text: `${LABEL} a question.` });
      const context = { message_id: receipt.messageId };
      await sent({ text: `${LABEL} a reply to it.`, payload: { context } });
    },
  },
  {
    title: 'should tell a template that is none as a message to correct',
    run: async () => {
      const template = { name: 'mailer_e2e_none', language: 'en_US' };
      const { category, told } = await refusalOf({ template });
      assert.equal(category, 'validation', told);
    },
  },
  {
    title: 'should tell a template with the wrong parameters as a message to correct',
    run: async () => {
      const components = [{ type: 'body', parameters: [{ type: 'text', text: 'x' }] }];
      const template = { name: 'hello_world', language: 'en_US', components };
      const { category, told } = await refusalOf({ template });
      assert.equal(category, 'validation', told);
    },
  },
  {
    title: 'should tell a number that is not of the token as a configuration',
    run: async () => {
      const config = { ...configOf(), whatsapp: { phoneNumberId: '100000000000001' } };
      const { category, told } = await refusalOf({ text: LABEL }, config);
      assert.equal(category, 'configuration', told);
    },
  },
];

const WHATSAPP_ROUTE = {
  id: 'meta-whatsapp',
  name: 'WhatsApp',
  subpath: 'meta',
  channel: 'whatsapp',
  Transport: MetaTransport,
  needs: ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_TO', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_WROTE_AT'],
  found: ['WHATSAPP_WROTE_AT'],
  help: {
    WHATSAPP_ACCESS_TOKEN: 'API Setup of the app, Generate access token',
    WHATSAPP_PHONE_NUMBER_ID: 'API Setup, Phone number ID under the number it sends from',
    WHATSAPP_TO: 'your number in WhatsApp, as +380671234567, added to the list of API Setup',
  },
  stale,
  discover,
  config: configOf,
  refused: () => ({ ...configOf(), accessToken: 'EAAGinvalid' }),
  message: ({ text, buttons, media }) => messageOf({ text, buttons, media }),
  // A number for fiction, which is not on the list of the test number.
  invalid: ({ text }) => messageOf({ to: '+12025550143', text }),
  cases: CASES,
};

module.exports = { META_ROUTES: [WHATSAPP_ROUTE] };
