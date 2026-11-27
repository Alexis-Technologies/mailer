// Not ported: the error of ./queue, with a stable `code`: a job enqueued
// again under its key for another message, or a job that is not one.

// A failure of the queue: `ALX_ERR_QUEUE_KEY_REUSED`, `queue.invalid_job`,
// `queue.unsupported_version`, `queue.hash_mismatch`,
// `queue.signature_invalid`, `queue.codec_missing` or `queue.codec_failed`.
class QueueError extends Error {
  constructor(message, options = {}) {
    super(message, options);
    this.name = 'QueueError';
    this.code = options.code;
    this.jobIds = options.jobIds;
    this.answers = options.answers;
  }
}

// The failure of the data of a job that is not one: `queue.invalid_job`.
const invalidJob = (message) =>
  new QueueError(`Invalid job: ${message}`, { code: 'queue.invalid_job' });

module.exports = { QueueError, invalidJob };
