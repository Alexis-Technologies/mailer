// Not ported: the options of the APNs transport: the team, the key and its
// id of token authentication, the topic of the app, and the environment,
// which is named, never read from NODE_ENV (AP1).

const { MailerTypeError } = require('../core/errors.js');
const { checkConcurrency, checkRequestOptions, checkSecureUrl } = require('../internal/config.js');
const { privateKeyOf } = require('../internal/jwt.js');

const HOSTS = new Map([
  ['production', 'https://api.push.apple.com'],
  ['sandbox', 'https://api.sandbox.push.apple.com'],
]);
// A team id and a key id of Apple: ten characters of A-Z and 0-9.
const APPLE_ID = /^[A-Z0-9]{10}$/;

// A period of the HTTP/2 session: a positive number of milliseconds a timer
// keeps.
const checkMilliseconds = (value, name) => {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !(value > 0) || value > 2 ** 31 - 1) {
    throw new MailerTypeError(`ApnsTransport: ${name} must be a positive number of milliseconds.`, {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  return value;
};

// The most HTTP/2 sessions to APNs, each of up to a thousand streams.
const checkSessions = (value) => {
  if (value === undefined) return undefined;
  if (!Number.isInteger(value) || value < 1 || value > 64) {
    throw new MailerTypeError('ApnsTransport: maxSessions must be a whole number of 1 to 64.', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  return value;
};

const checkAppleId = (value, name) => {
  if (typeof value !== 'string' || !APPLE_ID.test(value)) {
    throw new MailerTypeError(`ApnsTransport: ${name} must be the ten characters Apple gives it.`, {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  return value;
};

/**
 * Resolves the options of the APNs transport.
 *
 * @param config The options.
 * @returns The options with their defaults, the key read.
 * @throws {MailerTypeError} `ALX_ERR_INVALID_CONFIG` If an option is invalid.
 * @internal
 */
const createApnsConfig = (config = {}) => {
  const host = HOSTS.get(config.environment);
  if (host === undefined) {
    throw new MailerTypeError(
      'ApnsTransport: environment must be production or sandbox, as the token of a ' +
        'device is of one of them.',
      { code: 'ALX_ERR_INVALID_CONFIG' },
    );
  }
  if (typeof config.topic !== 'string' || config.topic === '') {
    throw new MailerTypeError('ApnsTransport needs topic, the bundle id of the app.', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  const resolved = {
    teamId: checkAppleId(config.teamId, 'teamId'),
    keyId: checkAppleId(config.keyId, 'keyId'),
    privateKey: privateKeyOf(config.privateKey, 'ES256', 'ApnsTransport: privateKey'),
    topic: config.topic,
    environment: config.environment,
    baseUrl: config.baseUrl ?? host,
    tls: config.tls,
    pingIntervalMs: checkMilliseconds(config.pingIntervalMs, 'pingIntervalMs'),
    pingTimeoutMs: checkMilliseconds(config.pingTimeoutMs, 'pingTimeoutMs'),
    maxSessions: checkSessions(config.maxSessions),
    timeout: config.timeout ?? 30000,
    retries: config.retries ?? 3,
    concurrency: config.concurrency ?? 10,
    headers: config.headers ?? {},
    fetch: config.fetch,
    logger: config.logger,
    generateId: config.generateId,
    now: config.now ?? Date.now,
  };
  checkRequestOptions(resolved.timeout, resolved.retries);
  checkSecureUrl(resolved.baseUrl, 'baseUrl');
  checkConcurrency(resolved.concurrency);
  return resolved;
};

module.exports = { createApnsConfig };
