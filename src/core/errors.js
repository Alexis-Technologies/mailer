// Not ported: the errors of the input mailer refuses (an option, an
// argument, a message), each with a code of alexiskills (`ALX_ERR_*`). They
// extend TypeError and RangeError, as the plain ones they replace did, so
// that `instanceof` tells them apart as before; their code says what failed.

/**
 * An option, an argument or a message of the wrong type or shape.
 */
class MailerTypeError extends TypeError {
  /**
   * @param code What failed, such as `ALX_ERR_INVALID_CONFIG`.
   * @param message What is wrong.
   * @param options `cause`.
   */
  constructor(code, message, options) {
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
   * @param code What failed, such as `ALX_ERR_LIMIT_EXCEEDED`.
   * @param message What is wrong.
   * @param options `cause`.
   */
  constructor(code, message, options) {
    super(message, options);
    this.name = 'MailerRangeError';
    this.code = code;
  }
}

module.exports = { MailerTypeError, MailerRangeError };
