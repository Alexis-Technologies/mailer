// Ported from upyo v0.7.0 (packages/jmap/src/verify.test.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { createServer } = require('node:http');
const { JmapTransport } = require('../../src/jmap/jmap-transport.js');
const { JmapApiError } = require('../../src/jmap/errors.js');
const { createMessage } = require('../../src/core/message.js');

const core = 'urn:ietf:params:jmap:core';
const mail = 'urn:ietf:params:jmap:mail';
const submission = 'urn:ietf:params:jmap:submission';

const setup = async () => {
  const calls = [];
  const authorizations = [];
  let base = '';
  const state = {
    status: 200,
    stall: '',
    identity: 'identity',
    drafts: true,
    methodError: false,
    duplicate: false,
    wrongAccount: false,
    contradiction: false,
    session: {},
  };
  let resolveStalled;
  const stalledPromise = new Promise((resolve) => {
    resolveStalled = resolve;
  });
  const stalled = { promise: stalledPromise, resolve: resolveStalled };
  const server = createServer(async (req, res) => {
    req.on('error', () => {});
    authorizations.push(req.headers.authorization);
    const reply = (data) => {
      res.writeHead(state.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (req.url === '/session') {
      calls.push('session');
      if (state.stall === 'session') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.flushHeaders();
        res.write('{');
        stalled.resolve();
        return;
      }
      reply(state.session);
      return;
    }
    const chunks = [];
    try {
      for await (const chunk of req) chunks.push(chunk);
    } catch {
      return;
    }
    const request = JSON.parse(Buffer.concat(chunks).toString());
    const [name, args, id] = request.methodCalls[0];
    calls.push(name);
    if (name === 'Email/set') {
      calls.push('EmailSubmission/set');
      reply({
        methodResponses: [
          ['Email/set', { created: { draft: { id: 'email' } } }, 'c0'],
          ['EmailSubmission/set', { created: { submission: { id: 'sent' } } }, 'c1'],
        ],
      });
      return;
    }
    if (state.stall === name) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.flushHeaders();
      res.write('{');
      stalled.resolve();
      return;
    }
    let list = [{ id: state.identity, email: '*@example.com' }];
    if (name === 'Mailbox/get') list = state.drafts ? [{ id: 'drafts', role: 'drafts' }] : [];
    const response = state.methodError
      ? ['error', { type: 'forbidden', description: 'Not allowed.' }, id]
      : [
          name,
          {
            accountId: state.wrongAccount ? 'other' : args.accountId,
            list,
            notFound: state.contradiction ? [state.identity] : [],
          },
          id,
        ];
    reply({
      methodResponses: state.duplicate ? [response, response] : [response],
    });
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  base = `http://127.0.0.1:${address.port}`;
  state.session = {
    capabilities: { [core]: {}, [mail]: {}, [submission]: {} },
    accounts: {
      a: {
        isReadOnly: false,
        accountCapabilities: { [mail]: {}, [submission]: {} },
      },
    },
    apiUrl: base + '/api',
  };
  return {
    state,
    calls,
    authorizations,
    stalled,
    base,
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
};

describe('JMAP verification', () => {
  it('should always perform fresh read-only discovery', async () => {
    const fixture = await setup();
    try {
      const transport = new JmapTransport({
        sessionUrl: fixture.base + '/session',
        bearerToken: 'token',
        identityId: 'identity',
        baseUrl: fixture.base,
        retries: 0,
      });
      assert.equal(await transport.verify(), undefined);
      await transport.verify();
      assert.deepEqual(fixture.calls, [
        'session',
        'Mailbox/get',
        'Identity/get',
        'session',
        'Mailbox/get',
        'Identity/get',
      ]);
      assert.ok(fixture.authorizations.every((value) => value === 'Bearer token'));
      fixture.state.status = 401;
      await assert.rejects(
        transport.verify(),
        (e) => e instanceof JmapApiError && e.statusCode === 401,
      );
    } finally {
      await fixture.close();
    }
  });

  for (const failure of [
    'capabilities',
    'accounts',
    'apiUrl',
    'readonly',
    'mailOnly',
    'unknownAccount',
    'identity',
    'drafts',
    'methodError',
    'duplicate',
    'wrongAccount',
    'contradiction',
  ]) {
    it(`should reject ${failure}`, async () => {
      const f = await setup();
      try {
        if (failure === 'capabilities' || failure === 'accounts' || failure === 'apiUrl') {
          f.state.session[failure] = null;
        } else if (failure === 'readonly') {
          f.state.session.accounts = {
            a: {
              isReadOnly: true,
              accountCapabilities: { [mail]: {}, [submission]: {} },
            },
          };
        } else if (failure === 'mailOnly') {
          f.state.session.accounts = {
            a: { isReadOnly: false, accountCapabilities: { [mail]: {} } },
          };
        } else if (failure === 'identity') f.state.identity = 'wrong';
        else if (failure === 'drafts') f.state.drafts = false;
        else if (failure !== 'unknownAccount') f.state[failure] = true;
        const transport = new JmapTransport({
          sessionUrl: f.base + '/session',
          basicAuth: { username: 'u', password: 'p' },
          accountId: failure === 'unknownAccount' ? 'missing' : undefined,
          identityId: 'identity',
          retries: 0,
        });
        await assert.rejects(
          transport.verify(),
          (e) =>
            e instanceof JmapApiError &&
            (failure !== 'methodError' || e.jmapErrorType === 'forbidden'),
        );
        assert.ok(
          f.calls.every((name) => ['session', 'Mailbox/get', 'Identity/get'].includes(name)),
        );
      } finally {
        await f.close();
      }
    });
  }

  for (const stage of ['session', 'Mailbox/get', 'Identity/get']) {
    for (const cancel of [false, true]) {
      it(`should settle on ${stage} body ${cancel ? 'cancellation' : 'timeout'}`, async () => {
        const f = await setup();
        f.state.stall = stage;
        const controller = new AbortController();
        const reason = new TypeError('Stopped.');
        try {
          const transport = new JmapTransport({
            sessionUrl: f.base + '/session',
            bearerToken: 'token',
            timeout: cancel ? 5000 : 100,
            retries: 0,
          });
          const pending = transport.verify({ signal: controller.signal });
          const checked = assert.rejects(pending, (e) =>
            cancel ? e === reason : e instanceof JmapApiError,
          );
          await f.stalled.promise;
          if (cancel) controller.abort(reason);
          await checked;
        } finally {
          controller.abort(reason);
          await f.close();
        }
      });
    }
  }

  it('should preserve arbitrary reasons of a pre-abort without I/O', async () => {
    const f = await setup();
    try {
      const transport = new JmapTransport({
        sessionUrl: f.base + '/session',
        bearerToken: 'token',
      });
      const controller = new AbortController();
      controller.abort(null);
      await assert.rejects(transport.verify({ signal: controller.signal }), (e) => e === null);
      assert.deepEqual(f.calls, []);
    } finally {
      await f.close();
    }
  });

  for (const accountId of [undefined, 'a']) {
    it(`should validate all Session accounts, configured=${accountId !== undefined && accountId !== null}`, async () => {
      const f = await setup();
      try {
        f.state.session.accounts = {
          broken: null,
          ...Object(f.state.session.accounts),
        };
        const transport = new JmapTransport({
          sessionUrl: f.base + '/session',
          bearerToken: 'token',
          accountId,
        });
        await assert.rejects(
          transport.verify(),
          (e) => e instanceof JmapApiError && e.message.includes('broken'),
        );
        assert.deepEqual(f.calls, ['session']);
      } finally {
        await f.close();
      }
    });
  }

  it('should bypass and preserve a populated delivery Session cache', async () => {
    const f = await setup();
    try {
      const transport = new JmapTransport({
        sessionUrl: f.base + '/session',
        bearerToken: 'token',
        identityId: 'identity',
        retries: 0,
      });
      const message = createMessage({
        from: 'a@example.com',
        to: 'b@example.com',
        subject: 'Test',
        content: { text: 'Test' },
      });
      assert.ok((await transport.send(message)).successful);
      assert.equal(f.calls.filter((c) => c === 'session').length, 1);
      f.state.status = 401;
      await assert.rejects(transport.verify(), JmapApiError);
      assert.equal(f.calls.filter((c) => c === 'session').length, 2);
      f.state.status = 200;
      await transport.verify();
      assert.equal(f.calls.filter((c) => c === 'session').length, 3);
      assert.ok((await transport.send(message)).successful);
      assert.equal(f.calls.filter((c) => c === 'session').length, 3);
    } finally {
      await f.close();
    }
  });

  it('should follow the structured-send account and honor explicit account selection', async () => {
    const f = await setup();
    try {
      f.state.session.accounts = {
        first: { isReadOnly: false, accountCapabilities: { [mail]: {} } },
        second: {
          isReadOnly: false,
          accountCapabilities: { [mail]: {}, [submission]: {} },
        },
      };
      const config = {
        sessionUrl: f.base + '/session',
        bearerToken: 'token',
        retries: 0,
      };
      await assert.rejects(
        new JmapTransport(config).verify(),
        (e) => e instanceof JmapApiError && e.message.includes('first'),
      );
      await new JmapTransport({ ...config, accountId: 'second' }).verify();
    } finally {
      await f.close();
    }
  });

  it('should tell onRetry of a read it retries', async (t) => {
    // Not ported: before, verify() retried its Mailbox/get and Identity/get
    // with no onRetry, though the type says the reads it retries are told.
    const fixture = await setup();
    t.after(() => fixture.close());
    t.mock.method(Math, 'random', () => 0);
    const served = globalThis.fetch;
    let failed = false;
    t.mock.method(globalThis, 'fetch', async (input, init) => {
      if (!failed && String(input).endsWith('/api') && String(init.body).includes('Mailbox/get')) {
        failed = true;
        return new Response('busy', { status: 503 });
      }
      return served(input, init);
    });
    const transport = new JmapTransport({
      sessionUrl: fixture.base + '/session',
      bearerToken: 'token',
      identityId: 'identity',
      baseUrl: fixture.base,
      retries: 1,
    });
    const events = [];
    await transport.verify({ onRetry: (event) => events.push(event) });
    assert.equal(events.length, 1);
    assert.equal(events[0].error.statusCode, 503);
  });
});
