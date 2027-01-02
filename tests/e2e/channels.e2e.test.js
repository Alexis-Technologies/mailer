// Not ported: the providers of the channels against their real APIs, a route
// of tests/helpers/e2e/routes.js each, skipped until its variables are set.
// `pnpm test:live <id>` runs one and records it: a provider is released only
// once every route of it has passed (CLAUDE.md, Release process).
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { describe, it } = require('node:test');
const { createMemoryAuditSink } = require('../../src/audit/index.js');
const { createMemoryQueue, createQueue } = require('../../src/queue/index.js');
const { createRouter } = require('../../src/router/index.js');
const { PICTURE_URL } = require('../helpers/e2e/capture.js');
const { ROUTES } = require('../helpers/e2e/routes.js');

const env = process.env;
const TIMEOUT = 60_000;
const BUTTON = { type: 'url', text: 'mailerat.vercel.app', url: 'https://mailerat.vercel.app/' };
const PICTURE = { url: PICTURE_URL, contentType: 'image/png' };

const NO_RECIPIENT = new Set(['invalid-recipient', 'unregistered', 'not-on-channel', 'blocked']);

const pause = () => new Promise((resolve) => setTimeout(resolve, 1000));

const skipOf = (needs) => {
  const missing = needs.filter((name) => !env[name]);
  return missing.length > 0 ? `set ${missing.join(', ')}` : false;
};

// A receipt of a send: its id, the channel of its message, the state the
// provider took it in, and for an SMS the segments it counted, when it does.
const assertSent = (receipt, message) => {
  assert.equal(
    receipt.successful,
    true,
    receipt.successful ? undefined : receipt.errorMessages.join(', '),
  );
  assert.ok(receipt.messageId);
  assert.equal(receipt.channel, message.channel);
  assert.ok(['accepted', 'sent'].includes(receipt.state), String(receipt.state));
  if (receipt.segments !== undefined) assert.ok(Number.isInteger(receipt.segments));
};

// The message as an application enqueues it: WhatsApp's template under the
// name the queue gives it.
const jobOf = ({ channel, to, title, text, template }) => {
  const input = { kind: 'content', channel, idempotencyKey: randomUUID(), maxAttempts: 1 };
  if (to !== undefined) input.to = to;
  if (title !== undefined) input.title = title;
  if (text !== undefined) input.text = text;
  if (template !== undefined) input.providerTemplate = template;
  return input;
};

// One route alone, for scripts/live-run.js.
const routes = env.E2E_ROUTE ? ROUTES.filter((route) => route.id === env.E2E_ROUTE) : ROUTES;

for (const route of routes) {
  const skip = skipOf(route.needs);
  const options = { skip, timeout: TIMEOUT };
  const text = `[E2E] ${route.name}: a message of @alexify/mailer.`;

  describe(`E2E ${route.name}`, () => {
    it('should send a text', options, async () => {
      await pause();
      const message = route.message({ text });
      assertSent(await new route.Transport(route.config()).send(message), message);
    });

    it('should send a text with a button', options, async (t) => {
      const message = route.message({ text: `${text} With a button.`, buttons: [BUTTON] });
      if (message.buttons === undefined) {
        t.skip('the route sends no button that opens a link');
        return;
      }
      await pause();
      assertSent(await new route.Transport(route.config()).send(message), message);
    });

    it('should send a medium by its URL', options, async (t) => {
      const message = route.message({ text: `${text} With a picture.`, media: [PICTURE] });
      if (message.media === undefined) {
        t.skip('the route sends no medium');
        return;
      }
      await pause();
      assertSent(await new route.Transport(route.config()).send(message), message);
    });

    it('should send two messages with sendMany', options, async () => {
      await pause();
      const transport = new route.Transport(route.config());
      const batch = [route.message({ text: `${text} 1` }), route.message({ text: `${text} 2` })];
      const receipts = [];
      for await (const receipt of transport.sendMany(batch)) receipts.push(receipt);
      assert.equal(receipts.length, 2);
      for (const receipt of receipts) assertSent(receipt, batch[0]);
    });

    it('should send a job of the queue once, through the router', options, async () => {
      await pause();
      const audit = createMemoryAuditSink();
      const driver = createMemoryQueue();
      const queue = createQueue({ driver, audit });
      const job = jobOf(route.message({ text: `${text} From the queue.` }));
      const { correlationId } = await queue.enqueue(job);
      const again = await queue.enqueue(job);
      assert.equal(again.duplicate, true);
      const worker = queue.createWorker({
        transport: createRouter({ [route.channel]: new route.Transport(route.config()) }),
      });
      await driver.drain();
      await worker.close();
      const state = audit.stateOf(correlationId);
      assert.ok(['accepted', 'sent'].includes(state), String(state));
    });

    it('should accept the credentials in verify()', options, async (t) => {
      const transport = new route.Transport(route.config());
      if (typeof transport.verify !== 'function') {
        t.skip('no verify(): its credentials are checked by a send alone');
        return;
      }
      await transport.verify();
    });

    it(
      'should refuse a recipient that is none, not retry it',
      { ...options, skip: skip || (!route.invalid && 'no recipient known to be none') },
      async () => {
        await pause();
        const receipt = await new route.Transport(route.config()).send(route.invalid({ text }));
        assert.equal(receipt.successful, false);
        assert.equal(receipt.retryable, false, receipt.errorMessages.join(', '));
        assert.ok(NO_RECIPIENT.has(receipt.errors[0].category), receipt.errors[0].category);
      },
    );

    it('should report refused credentials as an auth failure', options, async () => {
      await pause();
      const receipt = await new route.Transport(route.refused()).send(route.message({ text }));
      assert.equal(receipt.successful, false);
      assert.equal(receipt.retryable, false, receipt.errorMessages.join(', '));
      assert.equal(receipt.errors[0].category, 'auth', receipt.errorMessages.join(', '));
    });

    for (const { title, needs = [], run } of route.cases ?? []) {
      it(title, { ...options, skip: skip || skipOf(needs) }, async () => {
        await pause();
        await run();
      });
    }
  });
}
