// Not ported: a failure of a send that says how it is classified, made by
// this package before or in place of an answer of a provider: a recipient no
// provider would take, a message past its time, a token refused.

// A failure that carries its classification: `category`, `retryable` and the
// `statusCode` of the answer it stands for, read by `classifyReceiptError`
// as those of an error of a provider are.  Every instance has every field.
class DeliveryFailure extends Error {
  constructor(message, options = {}) {
    super(message, options);
    this.name = 'DeliveryFailure';
    this.category = options.category;
    this.retryable = options.retryable;
    this.statusCode = options.statusCode;
  }
}

module.exports = { DeliveryFailure };
