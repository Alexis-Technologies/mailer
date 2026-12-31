// Not ported: the requests of the Conversation API of Sinch
// (https://developers.sinch.com/docs/conversation/api-reference/conversation):
// a message of an app, with the token of an access key of its project, on the
// host of its region, and the categories of its errors. The SMS API of a
// service plan, which thinwrap sends by, is for existing integrations only
// since its end of sale on 15 April 2026.

const { Buffer } = require('node:buffer');
const { createApiClient } = require('../internal/api-client.js');
const { createClientCredentialsAuth } = require('../internal/client-credentials.js');
const { fetchDroppingRefused } = require('../internal/token-failure.js');

const STATUSES = new Map([
  [400, 'validation'],
  [401, 'auth'],
  // A key of another project, or an account out of credit.
  [403, 'configuration'],
  // An app of another project, or of another region.
  [404, 'configuration'],
  [429, 'rate-limit'],
]);
const RETRYABLE = new Set(['rate-limit', 'server-error']);
// After any of them Sinch may have taken the SMS, which no key dedupes (C44);
// a 503 took nothing and is sent again.
const AMBIGUOUS = new Set([500, 501, 502]);

// The error of an answer: Sinch documents it both in `error` and bare.
const errorOf = (json) => json?.error ?? json;

// The category of an error of Sinch, by its status.
const classifySinch = (status, json) => {
  const name = errorOf(json)?.status;
  const category = STATUSES.get(status) ?? (status >= 500 ? 'server-error' : undefined);
  return {
    category,
    retryable: category === undefined ? undefined : RETRYABLE.has(category),
    code: `sinch.${typeof name === 'string' && name !== '' ? name : `http_${status}`}`,
  };
};

const messageOf = (json) => {
  const message = errorOf(json)?.message;
  return typeof message === 'string' ? message : undefined;
};

// The client of the messages of an app.
const createSinchClient = (config) => {
  const key = Buffer.from(`${config.keyId}:${config.keySecret}`).toString('base64');
  const auth = createClientCredentialsAuth(config, {
    provider: 'Sinch',
    owner: 'the access key',
    headers: { Authorization: `Basic ${key}` },
  });
  // A token Sinch refuses is dropped, so that the next send asks for another.
  const fetch = fetchDroppingRefused(config.fetch, auth);
  const client = createApiClient(
    { ...config, fetch },
    {
      refreshesToken: true,
      id: 'sinch',
      label: 'Sinch',
      authorize: async (headers, { signal }) => {
        headers.set('Authorization', `Bearer ${await auth.token(signal)}`);
      },
      messageOf,
      classify: classifySinch,
      isAmbiguousStatus: (status) => AMBIGUOUS.has(status),
    },
  );
  const projectUrl = `${config.baseUrl}/v1/projects/${encodeURIComponent(config.projectId)}`;
  return {
    ...client,
    appUrl: `${projectUrl}/apps/${encodeURIComponent(config.appId)}`,
    send: (body, options) =>
      client.request({
        url: `${projectUrl}/messages:send`,
        body,
        signal: options?.signal,
        onRetry: options?.onRetry,
      }),
  };
};

module.exports = { classifySinch, createSinchClient };
