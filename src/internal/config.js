// Not ported: the checks of the options that every HTTP provider
// shares, made once, when its configuration is made.

const { MailerTypeError, MailerRangeError } = require('../core/errors.js');
const { isLoopbackHost } = require('./loopback.js');

/**
 * Checks the timeout and the retries of a provider's configuration.
 *
 * @param timeoutMs The timeout of an attempt in milliseconds, 0 or `Infinity`
 * for none.
 * @param retries How many times a failed attempt is retried.
 * @throws {RangeError} If either is not a number of that kind.
 * @internal
 */
const checkRequestOptions = (timeoutMs, retries) => {
  if (typeof timeoutMs !== 'number' || !(timeoutMs >= 0)) {
    throw new MailerRangeError(
      '`timeout` must be a number of milliseconds, 0 or Infinity for none: ' + String(timeoutMs),
      { code: 'ALX_ERR_INVALID_CONFIG' },
    );
  }
  if (!Number.isInteger(retries) || retries < 0) {
    throw new MailerRangeError('`retries` must be a non-negative integer: ' + String(retries), {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
};

/**
 * Checks that a URL of a provider's configuration keeps credentials off the
 * network in clear: HTTPS, or plain HTTP only to a loopback host.
 *
 * @param value The URL, as configured.
 * @param name The option it comes from, for the error.
 * @throws {TypeError} If it is not a URL, or neither HTTPS nor loopback HTTP.
 * @internal
 */
const checkSecureUrl = (value, name) => {
  let url = null;
  try {
    url = new URL(value);
  } catch {
    throw new MailerTypeError(`\`${name}\` must be a URL: ${String(value)}`, {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  // fetch refuses a URL with credentials, and its error prints the URL whole.
  if (url.username !== '' || url.password !== '') {
    throw new MailerTypeError(`\`${name}\` must carry no user or password; it is not shown here.`, {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  if (url.protocol === 'https:') return;
  if (url.protocol === 'http:' && isLoopbackHost(url.hostname)) return;
  throw new MailerTypeError(
    `\`${name}\` must use HTTPS, or plain HTTP only to a loopback host, ` +
      `so that credentials are not sent in clear: ${value}`,
    { code: 'ALX_ERR_INVALID_CONFIG' },
  );
};

/**
 * Checks how many messages a sendMany() of a provider sends at once.
 *
 * @param concurrency The most sends at once.
 * @throws {RangeError} If it is not a positive integer.
 * @internal
 */
const checkConcurrency = (concurrency) => {
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    throw new MailerRangeError('`concurrency` must be a positive integer: ' + String(concurrency), {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
};

/**
 * Checks an option that is a non-empty string when it is given.
 *
 * @internal
 */
const checkOptionalString = (value, name) => {
  if (value !== undefined && (typeof value !== 'string' || value === '')) {
    throw new MailerTypeError(`${name} must be a non-empty string.`, {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  return value;
};

/**
 * Checks an option that is a boolean when it is given.
 *
 * @internal
 */
const checkOptionalBoolean = (value, name) => {
  if (value !== undefined && typeof value !== 'boolean') {
    throw new MailerTypeError(`${name} must be a boolean.`, { code: 'ALX_ERR_INVALID_CONFIG' });
  }
  return value;
};

module.exports = {
  checkConcurrency,
  checkOptionalBoolean,
  checkOptionalString,
  checkRequestOptions,
  checkSecureUrl,
};
