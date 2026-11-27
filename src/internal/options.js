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

/**
 * Checks an argument that is a string, such as the id of a job: a store
 * puts it in a query, where an object would be an operator.
 *
 * @internal
 */
const checkString = (value, name) => {
  if (typeof value !== 'string') {
    throw new MailerTypeError(`${name} must be a string: ${String(value)}`, {
      code: 'ALX_ERR_INVALID_ARGUMENT',
    });
  }
  return value;
};

module.exports = { checkOptionalFunction, checkPositiveInteger, checkPositiveNumber, checkString };
