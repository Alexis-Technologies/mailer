// Ported from unemail v0.7.0 (src/drivers/tee.ts): the options of the tee.
// https://github.com/productdevbook/unemail — MIT, Copyright 2025 Wind

const { MailerTypeError } = require('../core/errors.js');
const {
  checkOptionalFunction,
  checkPositiveInteger,
  checkPositiveNumber,
} = require('../internal/options.js');

/**
 * Resolves the options of the tee.
 *
 * @param config The options.
 * @returns The options with their defaults.
 * @throws {MailerTypeError} `ALX_ERR_INVALID_CONFIG` If an option is invalid.
 * @internal
 */
const createTeeConfig = (config = {}) => {
  const mirrors = config.mirrors;
  if (!Array.isArray(mirrors) || mirrors.length === 0) {
    throw new MailerTypeError('mirrors must be a non-empty array of transports.', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  for (const mirror of mirrors) {
    if (typeof mirror?.send !== 'function') {
      throw new MailerTypeError('Every mirror must be a transport with a send method.', {
        code: 'ALX_ERR_INVALID_CONFIG',
      });
    }
  }
  const awaitMirrors = config.awaitMirrors ?? false;
  if (typeof awaitMirrors !== 'boolean') {
    throw new MailerTypeError('awaitMirrors must be a boolean.', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  return {
    mirrors: [...mirrors],
    timeout: checkPositiveNumber(config.timeout ?? 10000, 'timeout'),
    awaitMirrors,
    maxPending: checkPositiveInteger(config.maxPending ?? 100, 'maxPending'),
    onMirror: checkOptionalFunction(config.onMirror, 'onMirror'),
    logger: config.logger,
  };
};

module.exports = { createTeeConfig };
