// Ported from upyo v0.7.0 (packages/smtp/src/verify.integration.test.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { createMessage } = require('../../src/core/message.js');
const { isVerifiableTransport } = require('../../src/core/transport.js');
const {
  SmtpAuthResponseError,
  SmtpResponseError,
  SmtpTransport,
} = require('../../src/smtp/index.js');
const { MockSmtpServer } = require('../helpers/smtp/mock-smtp-server.js');

const deferred = () => {
  let resolve;
  let reject;
  // oxlint-disable-next-line promise/param-names -- upstream
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
};

const message = () =>
  createMessage({
    from: 'a@example.com',
    to: 'b@example.com',
    subject: 'Test',
    content: { text: 'Test' },
  });

const authKind = (auth) => {
  if (auth === undefined || auth === null) return 'none';
  return 'pass' in auth ? 'password' : 'oauth';
};

describe('SmtpTransport verify()', () => {
  for (const auth of [
    undefined,
    { user: 'u', pass: 'p' },
    {
      user: 'u',
      accessToken: 'token',
    },
  ]) {
    it(`should perform fresh setup without delivery, auth=${authKind(auth)}`, async () => {
      const server = new MockSmtpServer();
      const port = await server.start();
      const transport = new SmtpTransport({
        host: 'localhost',
        port,
        auth,
        poolSize: 1,
      });
      try {
        assert.ok(isVerifiableTransport(transport));
        assert.equal(await transport.verify(), undefined);
        await transport.verify();
        assert.equal(server.getConnectionCount(), 2);
        assert.equal(server.getReceivedMessages().length, 0);
        assert.ok(server.getReceivedCommands().every((c) => /^(EHLO|HELO|AUTH|QUIT)\b/.test(c)));
        if (auth) {
          server.setResponse('AUTH', {
            code: 535,
            message: 'Invalid credentials',
          });
          await assert.rejects(transport.verify(), SmtpAuthResponseError);
        }
      } finally {
        await transport.closeAllConnections();
        await server.stop();
      }
    });
  }

  it('should reject greeting/EHLO/TLS errors and release capacity', async () => {
    const server = new MockSmtpServer();
    const port = await server.start();
    const transport = new SmtpTransport({ host: 'localhost', port, poolSize: 1 });
    try {
      server.setResponse('GREETING', { code: 554, message: 'Unavailable' });
      await assert.rejects(
        transport.verify(),
        (e) => e instanceof SmtpResponseError && e.command === 'GREETING',
      );
      server.setResponse('GREETING', { code: 220, message: 'Ready' });
      server.setResponse('EHLO', { code: 500, message: 'Unsupported' });
      await transport.verify();
      assert.ok(server.getReceivedCommands().some((c) => c.startsWith('HELO ')));
      server.setResponse('HELO', { code: 550, message: 'Rejected' });
      await assert.rejects(transport.verify(), SmtpResponseError);
      server.setResponse('EHLO', { code: 250, message: 'Ready' });
      transport.config = { ...transport.config, requireTls: true };
      server.setResponse('STARTTLS', { code: 454, message: 'Unavailable' });
      await assert.rejects(
        transport.verify(),
        (e) => e instanceof SmtpResponseError && e.command === 'STARTTLS',
      );
      transport.config = { ...transport.config, requireTls: false };
      await transport.verify();
    } finally {
      await transport.closeAllConnections();
      await server.stop();
    }
  });

  it('should keep the slot of a fresh verification while a token callback is pending', async () => {
    const server = new MockSmtpServer();
    const port = await server.start();
    const entered = deferred();
    const token = deferred();
    let calls = 0;
    const transport = new SmtpTransport({
      host: 'localhost',
      port,
      poolSize: 1,
      auth: {
        user: 'u',
        accessToken: () => {
          if (++calls === 2) {
            entered.resolve();
            return token.promise;
          }
          return 'token';
        },
      },
    });
    try {
      assert.ok((await transport.send(message())).successful);
      const verification = transport.verify();
      await entered.promise;
      const controller = new AbortController();
      const queued = transport.verify({ signal: controller.signal });
      controller.abort('queued cancellation');
      await assert.rejects(queued, (e) => e === 'queued cancellation');
      const send = transport.send(message());
      assert.equal(server.getConnectionCount(), 2);
      assert.equal(calls, 2);
      token.resolve('token');
      await verification;
      assert.ok((await send).successful);
      assert.equal(calls, 3);
    } finally {
      token.resolve('token');
      await transport.closeAllConnections();
      await server.stop();
    }
  });

  it('should release a slot held by an uncooperative token provider on cancellation', async () => {
    const server = new MockSmtpServer();
    const port = await server.start();
    const entered = deferred();
    const token = deferred();
    let calls = 0;
    const transport = new SmtpTransport({
      host: 'localhost',
      port,
      poolSize: 1,
      auth: {
        user: 'u',
        accessToken: () => {
          if (++calls === 1) {
            entered.resolve();
            return token.promise;
          }
          return 'token';
        },
      },
    });
    try {
      const controller = new AbortController();
      const pending = transport.verify({ signal: controller.signal });
      await entered.promise;
      controller.abort('stop');
      await assert.rejects(pending, (e) => e === 'stop');
      token.reject(new TypeError('Late failure.'));
      await transport.verify();
      const aborted = new AbortController();
      aborted.abort(null);
      await assert.rejects(transport.verify({ signal: aborted.signal }), (e) => e === null);
      assert.equal(server.getConnectionCount(), 2);
    } finally {
      token.resolve('token');
      await transport.closeAllConnections();
      await server.stop();
    }
  });

  for (const warm of [false, true]) {
    it(`should release exactly one slot on a cancel during ${warm ? 'eviction' : 'final'} QUIT`, async () => {
      const { SmtpConnection } = require('../../src/smtp/smtp-connection.js');
      // oxlint-disable-next-line no-shadow -- upstream
      const { SmtpTransport } = require('../../src/smtp/smtp-transport.js');
      const server = new MockSmtpServer();
      const port = await server.start();
      const transport = new SmtpTransport({
        host: 'localhost',
        port,
        poolSize: 1,
      });
      const entered = deferred();
      const controller = new AbortController();
      const originalQuit = SmtpConnection.prototype.quit;
      try {
        if (warm) assert.ok((await transport.send(message())).successful);
        SmtpConnection.prototype.quit = async function (signal) {
          const socket = this.socket;
          assert.ok(socket);
          const write = socket.write;
          socket.write = () => {
            entered.resolve();
            return true;
          };
          try {
            await originalQuit.call(this, signal);
          } finally {
            socket.write = write;
          }
        };
        const pending = transport.verify({ signal: controller.signal });
        const checked = assert.rejects(pending, (e) => e === 'stop cleanup');
        await entered.promise;
        controller.abort('stop cleanup');
        await checked;
        SmtpConnection.prototype.quit = originalQuit;
        await transport.verify();
        assert.ok((await transport.send(message())).successful);
      } finally {
        controller.abort('stop cleanup');
        SmtpConnection.prototype.quit = originalQuit;
        await transport.closeAllConnections();
        await server.stop();
      }
    });
  }

  it('should drain admitted verification on shutdown and let newly arriving verification cancel', async () => {
    const server = new MockSmtpServer();
    const port = await server.start();
    const entered = deferred();
    const token = deferred();
    const transport = new SmtpTransport({
      host: 'localhost',
      port,
      poolSize: 1,
      auth: {
        user: 'u',
        accessToken: () => {
          entered.resolve();
          return token.promise;
        },
      },
    });
    try {
      const pending = transport.verify();
      await entered.promise;
      const closing = transport.closeAllConnections();
      const controller = new AbortController();
      const waiting = transport.verify({ signal: controller.signal });
      controller.abort('shutdown wait');
      await assert.rejects(waiting, (e) => e === 'shutdown wait');
      token.resolve('token');
      await pending;
      await closing;
      await transport.verify();
    } finally {
      token.resolve('token');
      await transport.closeAllConnections();
      await server.stop();
    }
  });

  it('should not leak the verification slot when connection establishment fails', async () => {
    const server = new MockSmtpServer();
    const port = await server.start();
    await server.stop();
    const transport = new SmtpTransport({
      host: 'localhost',
      port,
      poolSize: 1,
      connectionTimeout: 500,
    });
    try {
      await assert.rejects(transport.verify());
      await assert.rejects(transport.verify());
    } finally {
      await transport.closeAllConnections();
    }
  });

  it('should not cancel a shared OAuth2 refresh needed by a send when cancelled', async () => {
    const originalFetch = globalThis.fetch;
    const entered = deferred();
    const refreshed = deferred();
    let refreshes = 0;
    globalThis.fetch = () => {
      refreshes++;
      entered.resolve();
      return refreshed.promise;
    };
    const server = new MockSmtpServer();
    const port = await server.start();
    const transport = new SmtpTransport({
      host: 'localhost',
      port,
      poolSize: 2,
      auth: {
        user: 'u',
        clientId: 'client',
        refreshToken: 'refresh',
        tokenEndpoint: 'https://oauth.example.com/token',
      },
    });
    const controller = new AbortController();
    try {
      const verification = transport.verify({ signal: controller.signal });
      const checked = assert.rejects(verification, (e) => e === 'cancel verifier');
      await entered.promise;
      const send = transport.send(message());
      controller.abort('cancel verifier');
      await checked;
      refreshed.resolve(
        new Response(JSON.stringify({ access_token: 'token', expires_in: 3600 }), { status: 200 }),
      );
      assert.ok((await send).successful);
      assert.equal(refreshes, 1);
    } finally {
      controller.abort('cancel verifier');
      refreshed.resolve(
        new Response(JSON.stringify({ access_token: 'token', expires_in: 3600 }), { status: 200 }),
      );
      globalThis.fetch = originalFetch;
      await transport.closeAllConnections();
      await server.stop();
    }
  });
});
