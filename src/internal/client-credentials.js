// Not ported: an access token asked for with the client credentials of an
// application (OAuth 2.0, RFC 6749 §4.4), which the bot of Teams and the access
// key of Sinch share: held until five minutes before its end and asked for once
// however many sends want it, as internal/google-auth.js holds Google's.

const { readText } = require('./body.js');
const { createTokenCache } = require('./token-cache.js');
const { markUnsent } = require('./unsent.js');
const { parseJson, tokenFailure, tokenSignalOf } = require('./token-failure.js');

const MAX_ANSWER_BYTES = 64 * 1024;

// Makes the token source of an application: `provider` gives the token, and
// `owner` is whose it is, for the words of a failure.
const createClientCredentialsAuth = (config, { provider, owner, form, headers }) => {
  const make = async () => {
    let response = null;
    try {
      response = await (config.fetch ?? globalThis.fetch)(config.tokenUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
          ...headers,
        },
        body: new URLSearchParams({ grant_type: 'client_credentials', ...form }).toString(),
        redirect: 'manual',
        // The token is shared, so no caller's signal ends its request.
        signal: tokenSignalOf(config.timeout ?? 30_000),
      });
    } catch (error) {
      throw markUnsent(error);
    }
    const text = await readText(response, MAX_ANSWER_BYTES).catch((error) => {
      throw markUnsent(error);
    });
    const json = parseJson(text);
    if (!response.ok) {
      throw tokenFailure(`${provider} refused the token of ${owner}`, response.status, json, text);
    }
    if (typeof json?.access_token !== 'string' || !(json.expires_in > 0)) {
      throw markUnsent(new Error(`${provider} answered the token request with no access_token.`));
    }
    return { token: json.access_token, expiresAt: config.now() + json.expires_in * 1000 };
  };
  const cache = createTokenCache(make, { now: config.now, logger: config.logger });
  return {
    token: (signal) => cache.get(signal),
    invalidate: (token) => cache.invalidate(token),
  };
};

module.exports = { createClientCredentialsAuth };
