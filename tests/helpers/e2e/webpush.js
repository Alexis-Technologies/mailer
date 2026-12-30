// Not ported: the live runs of ./webpush: the browsers of this machine, each
// with the push service of its maker, subscribed on a page it serves itself
// (webpush-page.js).
const assert = require('node:assert/strict');
const { createECDH, randomUUID } = require('node:crypto');
const { createChannelMessage } = require('../../../src/channels/index.js');
const { WebPushTransport } = require('../../../src/webpush/index.js');
const { openChrome, openFirefox } = require('./browsers.js');
const { PICTURE_URL, waitFor } = require('./capture.js');
const { ORIGIN, withPage } = require('./webpush-page.js');

const env = process.env;
const LINK = 'https://mailerat.vercel.app/';
// The most JSON the body of a push carries.
const MAX_JSON_BYTES = 3993;
const ALLOW_MILLISECONDS = 1_800_000;
const ARRIVE_MILLISECONDS = 30_000;

const vapidOf = () => {
  const pair = createECDH('prime256v1');
  pair.generateKeys();
  // Node drops the leading zeros of a private key, which is 32 bytes.
  const scalar = pair.getPrivateKey();
  const privateKey = Buffer.concat([Buffer.alloc(32 - scalar.length), scalar]);
  return {
    subject: LINK,
    publicKey: pair.getPublicKey().toString('base64url'),
    privateKey: privateKey.toString('base64url'),
  };
};

// The browsers, each told by the host of the endpoints it gives. Those with an
// `open` are started for the run; Safari, which nothing drives so, is opened
// by the person, and keeps its subscription for the next run.
const BROWSERS = [
  { id: 'chrome', browser: 'Chrome', host: '.googleapis.com', open: openChrome },
  { id: 'firefox', browser: 'Firefox', host: '.push.services.mozilla.com', open: openFirefox },
  // Apple takes pushes for a subscription dropped until it learns of it.
  { id: 'safari', browser: 'Safari', host: '.push.apple.com', isSlowToForget: true },
];

const routeOf = ({ id, browser, host, open, isSlowToForget = false }) => {
  const prefix = `WEBPUSH_${id.toUpperCase()}`;
  const own = `${prefix}_SUBSCRIPTION`;
  const dropped = `${prefix}_GONE`;
  const publicKey = `${prefix}_PUBLIC_KEY`;
  const privateKey = `${prefix}_PRIVATE_KEY`;
  const needs = [publicKey, privateKey, own, dropped];
  const label = `[E2E] ${browser}:`;
  const configOf = () => ({
    vapid: { subject: LINK, publicKey: env[publicKey], privateKey: env[privateKey] },
  });

  // Serves the page until the browser has subscribed, with keys of its own.
  const subscribe = async (visit) => {
    const keys = vapidOf();
    let found;
    const onSubscription = (body) => {
      const { subscription, gone } = JSON.parse(body);
      if (!new URL(subscription.endpoint).hostname.endsWith(host)) {
        return `This is not ${browser}: the run waits for it.`;
      }
      found = {
        [publicKey]: keys.publicKey,
        [privateKey]: keys.privateKey,
        [own]: JSON.stringify(subscription),
        [dropped]: JSON.stringify(gone),
      };
      return undefined;
    };
    return withPage({ publicKey: keys.publicKey, onSubscription }, async () => {
      await visit();
      const complaint = `${browser} did not subscribe.`;
      await waitFor(async () => found, complaint, ALLOW_MILLISECONDS);
      // The page hears that it is done before its server goes.
      await new Promise((resolve) => setTimeout(resolve, 500));
      return found;
    });
  };

  // The browser for one run, subscribed.
  const session = async () => {
    let started;
    try {
      const variables = await subscribe(async () => {
        started = await open(ORIGIN);
        const said = await started.evaluate('press()');
        if (!said.startsWith('Done')) throw new Error(`${browser}: ${said}`);
      });
      return { variables, close: started.close };
    } catch (error) {
      await started?.close();
      throw error;
    }
  };
  const discover = (say) =>
    subscribe(async () => say(`Open ${ORIGIN} in ${browser} and press the button.`));

  const messageOf = (fields, to = env[own]) =>
    createChannelMessage({
      channel: 'push',
      to: JSON.parse(to),
      title: '@alexify/mailer',
      ...fields,
    });

  // What the browser decrypted of a push, found by the mark of its data.
  const received = async (fields) => {
    const mark = randomUUID();
    const arrived = [];
    const onPush = (text) => {
      arrived.push(text);
    };
    return withPage({ onPush }, async () => {
      const message = messageOf({ ...fields, data: { ...fields.data, mark } });
      const receipt = await new WebPushTransport(configOf()).send(message);
      assert.equal(receipt.successful, true, receipt.errorMessages?.join(', '));
      assert.equal(receipt.state, 'sent');
      const text = await waitFor(
        async () => arrived.find((push) => push.includes(mark)),
        `${browser} showed no such push: is it open?`,
        ARRIVE_MILLISECONDS,
      );
      const push = JSON.parse(text);
      delete push.data.mark;
      return { ...push, bytes: Buffer.byteLength(text) };
    });
  };

  const cases = [
    {
      title: 'should reach the browser as it was sent',
      run: async () => {
        const { bytes: _bytes, ...push } = await received({
          text: `${label} Рахунок №42 <b>&</b> 🎉`,
          data: { order: '42' },
          media: [{ url: PICTURE_URL, contentType: 'image/png' }],
          buttons: [
            { type: 'url', text: 'Open', url: LINK },
            { type: 'reply', text: 'Later', id: 'later:42' },
          ],
          payload: { icon: PICTURE_URL, requireInteraction: false },
        });
        assert.deepEqual(push, {
          title: '@alexify/mailer',
          body: `${label} Рахунок №42 <b>&</b> 🎉`,
          image: PICTURE_URL,
          data: { order: '42' },
          actions: [
            { action: LINK, title: 'Open', url: LINK },
            { action: 'later:42', title: 'Later' },
          ],
          icon: PICTURE_URL,
          requireInteraction: false,
        });
      },
    },
    {
      title: 'should reach the browser at its largest',
      run: async () => {
        const empty = { title: '@alexify/mailer', body: '', data: { mark: randomUUID() } };
        const room = MAX_JSON_BYTES - Buffer.byteLength(JSON.stringify(empty));
        const { bytes, body } = await received({ text: 'x'.repeat(room) });
        assert.equal(bytes, MAX_JSON_BYTES);
        assert.equal(body.length, room);
      },
    },
    {
      title: 'should reach the browser with a topic, an urgency and an expiry',
      run: async () => {
        const text = `${label} a topic, urgent, for a minute.`;
        const push = await received({
          text,
          priority: 'high',
          expiresAt: new Date(Date.now() + 60_000),
          payload: { topic: 'mailer-e2e' },
        });
        assert.equal(push.body, text);
        assert.equal(push.topic, undefined);
      },
    },
  ];
  if (!isSlowToForget) {
    cases.push({
      title: 'should tell a subscription the browser dropped as unregistered',
      run: async () => {
        const message = messageOf({ text: `${label} to nobody.` }, env[dropped]);
        const receipt = await new WebPushTransport(configOf()).send(message);
        assert.equal(receipt.successful, false);
        const told = receipt.errorMessages.join(', ');
        assert.equal(receipt.errors[0].category, 'unregistered', told);
        assert.equal(receipt.retryable, false, told);
      },
    });
  }

  return {
    id: `webpush-${id}`,
    name: `Web Push of ${browser}`,
    subpath: 'webpush',
    channel: 'push',
    Transport: WebPushTransport,
    needs,
    found: needs,
    ...(open === undefined ? { discover } : { session }),
    config: configOf,
    // Another pair: the push service refuses a JWT of a key the browser did
    // not subscribe with.
    refused: () => ({ vapid: vapidOf() }),
    message: (fields) => messageOf(fields),
    // The endpoint of the browser, its end another: a subscription of nobody.
    invalid: (fields) => {
      const subscription = JSON.parse(env[own]);
      const endpoint = `${subscription.endpoint.slice(0, -12)}${'A'.repeat(12)}`;
      return messageOf(fields, JSON.stringify({ ...subscription, endpoint }));
    },
    cases,
  };
};

const WEBPUSH_ROUTES = BROWSERS.map(routeOf);

module.exports = { WEBPUSH_ROUTES };
