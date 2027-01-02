// Not ported: tests of the channels of node:diagnostics_channel the package publishes on
// (internal/diagnostics.js): an attempt of a request of an HTTP provider, a run of a job and a
// request of a webhook verifier, each without a recipient, a path or a secret.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const diagnostics = require('node:diagnostics_channel');
const { DIAGNOSTICS_CHANNELS, createMessage } = require('../../index.js');
const { PostmarkTransport } = require('../../src/postmark/index.js');
const { createPostmarkWebhookVerifier } = require('../../src/webhooks/postmark/index.js');
const { createJobHandler } = require('../../src/queue/index.js');

const listen = (t, name) => {
  const messages = [];
  const onMessage = (message) => messages.push(message);
  diagnostics.subscribe(name, onMessage);
  t.after(() => diagnostics.unsubscribe(name, onMessage));
  return messages;
};

const message = () =>
  createMessage({
    from: 'shop@example.com',
    to: 'bob@example.com',
    subject: 'Hello',
    content: { text: 'Hi' },
  });

describe('Diagnostics channels', () => {
  it('should name its channels under alexify:mailer', () => {
    assert.deepStrictEqual(DIAGNOSTICS_CHANNELS, {
      httpRequest: 'alexify:mailer:http.request',
      queueJob: 'alexify:mailer:queue.job',
      webhook: 'alexify:mailer:webhook',
    });
  });

  it('should publish each attempt of a request of a provider, its host and not its path', async (t) => {
    const messages = listen(t, DIAGNOSTICS_CHANNELS.httpRequest);
    let calls = 0;
    t.mock.method(globalThis, 'fetch', async () => {
      calls++;
      return calls === 1
        ? new Response('{"Message":"Busy"}', { status: 503 })
        : Response.json({ MessageID: 'pm-1', ErrorCode: 0 });
    });
    const transport = new PostmarkTransport({ serverToken: 'secret-token', retries: 1 });
    assert.strictEqual((await transport.send(message())).successful, true);
    assert.strictEqual(messages.length, 2);
    assert.deepStrictEqual(
      messages.map(({ durationMs, ...rest }) => rest),
      [
        {
          provider: 'postmark',
          method: 'POST',
          host: 'api.postmarkapp.com',
          attempt: 1,
          statusCode: 503,
          outcome: 'answered',
        },
        {
          provider: 'postmark',
          method: 'POST',
          host: 'api.postmarkapp.com',
          attempt: 2,
          statusCode: 200,
          outcome: 'answered',
        },
      ],
    );
    assert.ok(messages[0].durationMs >= 0);
    assert.doesNotMatch(JSON.stringify(messages), /secret-token|bob@example\.com|\/email/);
  });

  it('should publish the run of a job with its outcome, no data', async (t) => {
    const messages = listen(t, DIAGNOSTICS_CHANNELS.queueJob);
    const transport = { id: 'fake', send: async () => ({ successful: true, messageId: 'm1' }) };
    const handler = createJobHandler({ transport });
    // A job whose data is not one fails at once, as any run is published.
    const job = { id: 'j1', name: 'mail', attempt: 1, data: { v: 1, to: 'bob@example.com' } };
    const outcome = await handler(job, new AbortController().signal);
    assert.strictEqual(outcome.type, 'fail');
    assert.strictEqual(messages.length, 1);
    const { durationMs, ...rest } = messages[0];
    assert.deepStrictEqual(rest, {
      jobId: 'j1',
      name: 'mail',
      attempt: 1,
      outcome: 'fail',
      code: outcome.code,
    });
    assert.ok(durationMs >= 0);
    assert.doesNotMatch(JSON.stringify(messages), /bob@example\.com/);
  });

  it('should publish a request a webhook verifier refused, with no listener of its own', async (t) => {
    const messages = listen(t, DIAGNOSTICS_CHANNELS.webhook);
    const verifier = createPostmarkWebhookVerifier({ username: 'u', password: 'p' });
    await assert.rejects(verifier.verify({ body: '{}' }));
    assert.strictEqual(messages.length, 1);
    assert.strictEqual(messages[0].provider, 'postmark');
    assert.strictEqual(messages[0].status, 'refused');
  });
});
