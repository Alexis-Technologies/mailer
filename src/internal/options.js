// Not ported: the checks of the options of the decorators, apart from those of
// the HTTP providers so that a decorator's bundle carries no URL checks.

const { MailerTypeError } = require('../core/errors.js');

/**
 * Checks an optional function.
 *
 * @internal
 */
const checkOptionalFunction = (value, name) => {
  if (value !== undefined && typeof value !== 'function') {
    throw new MailerTypeError(`${name} must be a function.`, { code: 'ALX_ERR_INVALID_CONFIG' });
  }
  return value;
};

/**
 * Checks a finite number above zero.
 *
 * @internal
 */
const checkPositiveNumber = (value, name) => {
  if (typeof value !== 'number' || !(value > 0) || value === Infinity) {
    throw new MailerTypeError(`${name} must be a positive number: ${String(value)}`, {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  return value;
};

/**
 * Checks a whole number above zero.
 *
 * @internal
 */
const checkPositiveInteger = (value, name) => {
  if (!Number.isInteger(value) || value < 1) {
    throw new MailerTypeError(`${name} must be a positive integer: ${String(value)}`, {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  return value;
};

module.exports = { checkOptionalFunction, checkPositiveInteger, checkPositiveNumber };
