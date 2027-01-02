// Not ported: the options of the Sinch transport: the project, its app of the
// Conversation API and an access key of it, the region of the app, the sender
// and the callback of its delivery receipts.

const { MailerTypeError } = require('../core/errors.js');
const { checkCredential } = require('../internal/api-steps.js');
const { checkWebhookUrl } = require('../internal/channel/webhook-url.js');
const { checkConcurrency, checkRequestOptions, checkSecureUrl } = require('../internal/config.js');

// The regions of the Conversation API, each a host the token is sent to.
const REGIONS = new Set(['us', 'eu', 'br']);

// Resolves the options of the Sinch transport.
const createSinchConfig = (config = {}) => {
  const region = config.region ?? 'us';
  if (!REGIONS.has(region)) {
    throw new MailerTypeError(
      `SinchTransport: region must be one of us, eu and br: ${String(region)}`,
      { code: 'ALX_ERR_INVALID_CONFIG' },
    );
  }
  const resolved = {
    projectId: checkCredential(config.projectId, 'projectId', 'SinchTransport'),
    appId: checkCredential(config.appId, 'appId', 'SinchTransport'),
    keyId: checkCredential(config.keyId, 'keyId', 'SinchTransport'),
    keySecret: checkCredential(config.keySecret, 'keySecret', 'SinchTransport'),
    region,
    baseUrl: config.baseUrl ?? `https://${region}.conversation.api.sinch.com`,
    tokenUrl: config.tokenUrl ?? 'https://auth.sinch.com/oauth2/token',
    from: config.from,
    callbackUrl: config.callbackUrl,
    timeout: config.timeout ?? 30000,
    retries: config.retries ?? 3,
    concurrency: config.concurrency ?? 10,
    headers: config.headers ?? {},
    fetch: config.fetch,
    logger: config.logger,
    now: config.now ?? Date.now,
  };
  checkRequestOptions(resolved.timeout, resolved.retries);
  checkSecureUrl(resolved.baseUrl, 'baseUrl');
  checkSecureUrl(resolved.tokenUrl, 'tokenUrl');
  if (resolved.callbackUrl !== undefined) checkWebhookUrl(resolved.callbackUrl, 'callbackUrl');
  checkConcurrency(resolved.concurrency);
  return resolved;
};

module.exports = { createSinchConfig };
