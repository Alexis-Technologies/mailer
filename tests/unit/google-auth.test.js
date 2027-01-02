// Not ported: tests of the access token of a service account of Google
// (internal/google-auth.js), against a fetch of the test's own.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { Buffer } = require('node:buffer');
const { generateKeyPairSync, verify } = require('node:crypto');
const { createGoogleAuth } = require('../../src/internal/google-auth.js');
const { isUnsentRequestError } = require('../../src/internal/unsent.js');

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const serviceAccount = {
  type: 'service_account',
  client_email: 'fcm@demo.iam.gserviceaccount.com',
  private_key_id: 'kid-1',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  token_uri: 'https://evil.example/token',
};
const SCOPES = ['https://www.googleapis.com/auth/firebase.messaging'];

const tokenServer = (
  answer = () => Response.json({ access_token: 'ya29.a', expires_in: 3599 }),
) => {
  const requests = [];
  const fetch = async (url, init) => {
    requests.push({ url: String(url), init, form: new URLSearchParams(init.body) });
    return answer(requests.length);
  };
  return { fetch, requests };
};

describe('Google auth', () => {
  it('should fetch a token once with an assertion signed by the account', async () => {
    const server = tokenServer();
    let time = Date.parse('2026-11-08T09:00:00Z');
    const auth = createGoogleAuth({
      serviceAccount,
      scopes: SCOPES,
      fetch: server.fetch,
      now: () => time,
    });
    const tokens = await Promise.all([auth.token(), auth.token(), auth.token()]);
    assert.deepStrictEqual(tokens, ['ya29.a', 'ya29.a', 'ya29.a']);
    assert.strictEqual(server.requests.length, 1);
    const [request] = server.requests;
    // Not the token_uri of the file: where the assertion goes is the code's.
    assert.strictEqual(request.url, 'https://oauth2.googleapis.com/token');
    assert.strictEqual(request.init.redirect, 'manual');
    assert.strictEqual(request.init.headers['Content-Type'], 'application/x-www-form-urlencoded');
    assert.strictEqual(
      request.form.get('grant_type'),
      'urn:ietf:params:oauth:grant-type:jwt-bearer',
    );
    const [header, claims, signature] = request.form.get('assertion').split('.');
    assert.deepStrictEqual(JSON.parse(Buffer.from(header, 'base64url')), {
      alg: 'RS256',
      typ: 'JWT',
      kid: 'kid-1',
    });
    const iat = time / 1000;
    assert.deepStrictEqual(JSON.parse(Buffer.from(claims, 'base64url')), {
      iss: serviceAccount.client_email,
      scope: SCOPES[0],
      aud: 'https://oauth2.googleapis.com/token',
      iat,
      exp: iat + 3600,
    });
    assert.ok(
      verify(
        'sha256',
        Buffer.from(`${header}.${claims}`),
        publicKey,
        Buffer.from(signature, 'base64url'),
      ),
    );
    // Held until five minutes before its end, then made anew apart, the one
    // held serving meanwhile (changed by C40).
    time += 54 * 60 * 1000;
    assert.strictEqual(await auth.token(), 'ya29.a');
    time += 2 * 60 * 1000;
    assert.strictEqual(await auth.token(), 'ya29.a');
    for (let i = 0; i < 20 && server.requests.length < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.strictEqual(server.requests.length, 2);
    auth.invalidate('ya29.a');
    await auth.token();
    assert.strictEqual(server.requests.length, 3);
  });

  it('should classify a refused account as auth, and send no request of the provider', async () => {
    const refused = tokenServer(() =>
      Response.json(
        { error: 'invalid_grant', error_description: 'Invalid JWT Signature.' },
        { status: 400 },
      ),
    );
    await assert.rejects(
      createGoogleAuth({ serviceAccount, scopes: SCOPES, fetch: refused.fetch }).token(),
      (error) => {
        assert.match(error.message, /Invalid JWT Signature/);
        assert.strictEqual(error.statusCode, 400);
        assert.strictEqual(error.category, 'auth');
        assert.strictEqual(error.retryable, false);
        assert.ok(isUnsentRequestError(error));
        return true;
      },
    );
    const down = tokenServer(() => new Response('upstream', { status: 503 }));
    await assert.rejects(
      createGoogleAuth({ serviceAccount, scopes: SCOPES, fetch: down.fetch }).token(),
      (error) => {
        assert.strictEqual(error.statusCode, 503);
        assert.strictEqual(error.category, undefined);
        assert.ok(isUnsentRequestError(error));
        return true;
      },
    );
    const lost = createGoogleAuth({
      serviceAccount,
      scopes: SCOPES,
      fetch: async () => {
        throw new TypeError('fetch failed');
      },
    });
    await assert.rejects(lost.token(), (error) => isUnsentRequestError(error));
    const empty = tokenServer(() => Response.json({ token_type: 'Bearer' }));
    await assert.rejects(
      createGoogleAuth({ serviceAccount, scopes: SCOPES, fetch: empty.fetch }).token(),
      (error) => /no access_token/.test(error.message) && isUnsentRequestError(error),
    );
    const huge = tokenServer(() => new Response('x'.repeat(70_000)));
    await assert.rejects(
      createGoogleAuth({ serviceAccount, scopes: SCOPES, fetch: huge.fetch }).token(),
      (error) => error instanceof RangeError && isUnsentRequestError(error),
    );
  });

  it('should check the account, its key, the scopes and the URL when made', async () => {
    const make = (options) => () =>
      createGoogleAuth({ serviceAccount, scopes: SCOPES, ...options });
    assert.throws(make({ serviceAccount: null }), /service account/);
    assert.throws(
      make({ serviceAccount: { ...serviceAccount, client_email: '' } }),
      /service account/,
    );
    assert.throws(
      make({ serviceAccount: { ...serviceAccount, type: 'authorized_user' } }),
      /authorized_user/,
    );
    assert.throws(make({ serviceAccount: { ...serviceAccount, private_key: 'x' } }), /private_key/);
    assert.throws(make({ scopes: [] }), /scopes/);
    assert.throws(make({ tokenUrl: 'http://tokens.example/token' }), /HTTPS/);
    // Changed after C74: 0 means no deadline, as for the requests of a transport.
    assert.throws(make({ timeout: -1 }), RangeError);
    assert.throws(make({ timeout: '5' }), RangeError);
    const { private_key_id: _kid, ...unkeyed } = serviceAccount;
    const server = tokenServer();
    await createGoogleAuth({
      serviceAccount: unkeyed,
      scopes: SCOPES,
      tokenUrl: 'http://127.0.0.1:9/token',
      fetch: server.fetch,
    }).token();
    // A loopback URL for a test, and no kid for an account without its id.
    assert.strictEqual(server.requests[0].url, 'http://127.0.0.1:9/token');
    const header = server.requests[0].form.get('assertion').split('.')[0];
    assert.deepStrictEqual(JSON.parse(Buffer.from(header, 'base64url')), {
      alg: 'RS256',
      typ: 'JWT',
    });
  });

  it('should bound the reason of a refusal, and write an object of an error', async () => {
    // Before: a page of 64 KiB went whole into the message of the error, and an
    // `error` of an object read "[object Object]".
    const page = tokenServer(
      () => new Response(`<html>${'x'.repeat(60_000)}</html>`, { status: 502 }),
    );
    await assert.rejects(
      createGoogleAuth({ serviceAccount, scopes: SCOPES, fetch: page.fetch }).token(),
      (error) => {
        assert.ok(error.message.length < 400, String(error.message.length));
        assert.ok(error.message.endsWith('…'));
        return true;
      },
    );
    const object = tokenServer(() =>
      Response.json({ error: { code: 403, status: 'PERMISSION_DENIED' } }, { status: 403 }),
    );
    await assert.rejects(
      createGoogleAuth({ serviceAccount, scopes: SCOPES, fetch: object.fetch }).token(),
      (error) => {
        assert.match(error.message, /PERMISSION_DENIED/);
        assert.ok(!error.message.includes('[object Object]'));
        return true;
      },
    );
  });

  it('should set no deadline on the token request for a timeout of 0 or Infinity', async () => {
    // Before: a timeout of 0 was refused, and Teams read one as 30 seconds, where
    // every request of a transport takes 0 and Infinity as none (bug 28).
    const signals = [];
    const server = tokenServer();
    const fetch = (url, init) => {
      signals.push(init.signal);
      return server.fetch(url, init);
    };
    for (const timeout of [0, Infinity]) {
      await createGoogleAuth({ serviceAccount, scopes: SCOPES, fetch, timeout }).token();
    }
    await createGoogleAuth({ serviceAccount, scopes: SCOPES, fetch, timeout: 5000 }).token();
    assert.deepStrictEqual([signals[0], signals[1]], [undefined, undefined]);
    assert.ok(signals[2] instanceof AbortSignal);
  });
});
