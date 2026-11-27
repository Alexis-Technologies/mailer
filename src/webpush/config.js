// Not ported: the options of the Web Push transport: the VAPID keys of the
// application, the time a push lives without an expiry of its own, and the
// check of the endpoints it sends to.

const { MailerTypeError } = require('../core/errors.js');
const { checkConcurrency, checkRequestOptions } = require('../internal/config.js');
const { lookup: dnsLookup } = require('node:dns').promises;
const { createGuardedFetch } = require('../internal/guarded-fetch.js');
const { DeliveryFailure } = require('../internal/delivery-failure.js');
const { checkOptionalFunction } = require('../internal/options.js');
const { markUnsent } = require('../internal/unsent.js');
const { checkVapid } = require('./vapid.js');

// Four weeks, the longest most push services keep a message.
const DEFAULT_TTL_SECONDS = 28 * 24 * 60 * 60;

// An endpoint whose name gives an address that is not public, refused by the
// socket before any byte is sent: a subscription to drop.
const refusedEndpoint = () =>
  markUnsent(
    new DeliveryFailure('Web Push: the endpoint of the subscription is not a public HTTPS URL.', {
      category: 'invalid-recipient',
      retryable: false,
    }),
  );

/**
 * Resolves the options of the Web Push transport.
 *
 * @param config The options.
 * @returns The options with their defaults.
 * @throws {MailerTypeError} `ALX_ERR_INVALID_CONFIG` If an option is invalid.
 * @internal
 */
const createWebPushConfig = (config = {}) => {
  const resolved = {
    vapid: checkVapid(config.vapid),
    ttl: config.ttl ?? DEFAULT_TTL_SECONDS,
    allowEndpoint: checkOptionalFunction(config.allowEndpoint, 'allowEndpoint'),
    lookup: checkOptionalFunction(config.lookup, 'lookup'),
    timeout: config.timeout ?? 30000,
    retries: config.retries ?? 3,
    concurrency: config.concurrency ?? 10,
    headers: config.headers ?? {},
    fetch: config.fetch,
    // With neither a fetch nor a check of the application, the address the
    // name of an endpoint gives is checked by the socket that connects to it,
    // which no DNS rebinding passes.
    isGuarded: config.fetch === undefined && config.allowEndpoint === undefined,
    generateId: config.generateId,
    logger: config.logger,
    now: checkOptionalFunction(config.now, 'now') ?? Date.now,
  };
  if (!Number.isInteger(resolved.ttl) || resolved.ttl < 0) {
    throw new MailerTypeError('ttl of WebPushTransport is a whole number of seconds.', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  checkRequestOptions(resolved.timeout, resolved.retries);
  checkConcurrency(resolved.concurrency);
  if (resolved.isGuarded) {
    const lookup = resolved.lookup ?? dnsLookup;
    resolved.fetch = createGuardedFetch({ lookup, refusal: refusedEndpoint });
  }
  return resolved;
};

module.exports = { createWebPushConfig };
