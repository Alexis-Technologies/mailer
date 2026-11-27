// Not ported: the errors of the input mailer refuses (an option, an
// argument, a message), each with a code of alexiskills (`ALX_ERR_*`). They
// extend TypeError and RangeError, as the plain ones they replace did, so
// that `instanceof` tells them apart as before; their code says what failed.

/**
 * An option, an argument or a message of the wrong type or shape.
 */
class MailerTypeError extends TypeError {
  /**
   * @param message What is wrong.
   * @param options `code`, what failed (`ALX_ERR_INVALID_ARGUMENT` unless
   * given), and `cause`.
   */
  constructor(message, options = {}) {
    const { code = 'ALX_ERR_INVALID_ARGUMENT' } = options;
    super(message, options);
    this.name = 'MailerTypeError';
    this.code = code;
  }
}

/**
 * A value out of its range: an option, a size over its limit, a message a
 * transport cannot send as it is, a URL or a path the options do not allow.
 */
class MailerRangeError extends RangeError {
  /**
   * @param message What is wrong.
   * @param options `code`, what failed (`ALX_ERR_INVALID_ARGUMENT` unless
   * given), and `cause`.
   */
  constructor(message, options = {}) {
    const { code = 'ALX_ERR_INVALID_ARGUMENT' } = options;
    super(message, options);
    this.name = 'MailerRangeError';
    this.code = code;
  }
}

module.exports = { MailerTypeError, MailerRangeError };
