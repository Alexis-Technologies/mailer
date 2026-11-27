// Not ported: what the stores of ./mongodb share in reading a collection of
// the MongoDB driver the application passes in, typed by the members they
// call, so the package depends on no version of it.

const { MailerTypeError } = require('../core/errors.js');

const METHODS = [
  'updateOne',
  'updateMany',
  'findOne',
  'findOneAndUpdate',
  'deleteOne',
  'find',
  'createIndex',
];

// Checks a collection of the MongoDB driver: `db.collection(name)`.
const checkCollection = (collection, what, methods = METHODS) => {
  for (const method of methods) {
    if (typeof collection?.[method] !== 'function') {
      throw new MailerTypeError(
        `${what} needs a collection of the MongoDB driver, with ${method}().`,
        { code: 'ALX_ERR_INVALID_CONFIG' },
      );
    }
  }
  return collection;
};

// Whether an error is MongoDB's duplicate key (E11000).
const isDuplicateKey = (error) => error?.code === 11000 || error?.code === 11001;

// The document `findOneAndUpdate` gave: the driver from 5.7 gives it as it
// is with `includeResultMetadata: false`, an older one in `{ value }`.
const documentOf = (result) => {
  if (result !== null && typeof result === 'object' && 'ok' in result && 'value' in result) {
    return result.value;
  }
  return result ?? null;
};

// The options of a call in a transaction, when there is one.
const sessionOf = (transaction, options = {}) =>
  transaction === undefined || transaction === null
    ? options
    : { ...options, session: transaction };

module.exports = { checkCollection, isDuplicateKey, documentOf, sessionOf };
