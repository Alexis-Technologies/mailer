// Not ported: the delay between two attempts, shared by ./retry, which waits
// it in the process, and ./queue, which hands it to the queue to schedule.

// Whether a value is a `ReceiptError`: a message, a code, a category and
// whether it is retryable.
const isReceiptError = (value) =>
  typeof value === 'object' &&
  value !== null &&
  typeof value.message === 'string' &&
  typeof value.code === 'string' &&
  typeof value.category === 'string' &&
  typeof value.retryable === 'boolean';

// The delay a failure asks to be waited before the next attempt: the
// `retryAfterMilliseconds` of a receipt error, or the first one among the
// errors of a failed receipt.
const retryAfterOf = (failure) => {
  if (failure === undefined || failure === null) return undefined;
  if (isReceiptError(failure)) return failure.retryAfterMilliseconds;
  if (failure.errors === undefined || failure.errors === null) return undefined;
  for (const error of failure.errors) {
    const delayMs = error.retryAfterMilliseconds;
    if (delayMs !== undefined && delayMs !== null) return delayMs;
  }
  return undefined;
};

// The exponential delay before the attempt after `attempt`: the base delay
// multiplied by the factor once per attempt made before it, at most the
// longest delay, and with full jitter a random part of it.
const computeBackoff = (attempt, backoff, jitter, random) => {
  const computedDelay = Math.min(
    backoff.baseDelayMilliseconds * Math.pow(backoff.factor, attempt - 1),
    backoff.maxDelayMilliseconds,
  );
  if (jitter === false || jitter === 'none') return computedDelay;
  return Math.floor(random() * computedDelay);
};

module.exports = { isReceiptError, retryAfterOf, computeBackoff };
