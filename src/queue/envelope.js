// Not ported: the data of a job sealed by a codec of the application's, such
// as an envelope encryption under its key or KMS. The store then holds what
// the codec made of the fields of the message, its addresses, context and
// attachments, and in clear only what a driver and a dashboard read: the
// version, the hash by which a duplicate is told, the signature and the trace
// context.

const { messageOf } = require('../internal/decorator.js');
const { QueueError, invalidJob: invalid } = require('./errors.js');
const { MailerTypeError } = require('../core/errors.js');

// The fields a sealed job keeps in clear, beside `enc`: an id of its message
// among them, by which a driver that gives a job up tells the audit.
const ENVELOPE = new Set(['v', 'hash', 'enqueuedAt', 'correlationId', 'mac', 'kid', 'trace']);

/**
 * Checks a codec: `encode(text)` and `decode(text)`, sync or async, each
 * giving a string.
 *
 * @param codec The codec, or nothing.
 * @returns The codec.
 * @throws {TypeError} If it is not one.
 * @internal
 */
const checkCodec = (codec) => {
  if (codec === undefined) return undefined;
  if (typeof codec?.encode !== 'function' || typeof codec?.decode !== 'function') {
    throw new MailerTypeError('codec must have encode(text) and decode(text).', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  return codec;
};

/**
 * Whether the data of a job is sealed.
 *
 * @internal
 */
const isSealed = (data) =>
  typeof data === 'object' && data !== null && typeof data.enc === 'string';

/**
 * Seals the data of a job: the fields of its message as the codec encodes
 * their JSON, the envelope in clear.
 *
 * @param data The data of the job, its hash and signature made.
 * @param codec The codec.
 * @returns The sealed data.
 * @throws {TypeError} If the codec gives no string.
 * @internal
 */
const sealJob = async (data, codec) => {
  const envelope = {};
  const fields = {};
  for (const key of Object.keys(data)) {
    if (ENVELOPE.has(key)) envelope[key] = data[key];
    else fields[key] = data[key];
  }
  const enc = await codec.encode(JSON.stringify(fields));
  if (typeof enc !== 'string' || enc === '') {
    throw new MailerTypeError('codec.encode must give a string.', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  envelope.enc = enc;
  return envelope;
};

/**
 * Opens the data of a job read from its store: sealed data as the codec
 * decodes it, unsealed data as it is.
 *
 * @param data The data of the job.
 * @param codec The codec, if any.
 * @returns The data in clear, to be checked by `parseJob`.
 * @throws {QueueError} `queue.codec_missing` for sealed data and no
 * codec; `queue.codec_failed` if the codec throws, with its error as
 * `cause`; `queue.invalid_job` if what it gives is not the fields of a job.
 * @internal
 */
const openJob = async (data, codec) => {
  if (!isSealed(data)) return data;
  if (codec === undefined) {
    throw new QueueError('The job is sealed, and this worker has no codec to open it.', {
      code: 'queue.codec_missing',
    });
  }
  let text = undefined;
  try {
    text = await codec.decode(data.enc);
  } catch (error) {
    throw new QueueError(`The codec could not open the job: ${messageOf(error)}`, {
      code: 'queue.codec_failed',
      cause: error,
    });
  }
  let fields = null;
  try {
    fields = JSON.parse(text);
  } catch {
    throw invalid('the codec gave no JSON.');
  }
  if (typeof fields !== 'object' || fields === null || Array.isArray(fields)) {
    throw invalid('the codec gave no object.');
  }
  const opened = {};
  for (const key of Object.keys(fields)) {
    // JSON.parse makes `__proto__` an own key, which the assignment below
    // would make the prototype of the job: fields that neither its hash nor
    // its MAC read, as they read its own keys.
    if (ENVELOPE.has(key) || key === 'enc' || key === '__proto__') {
      throw invalid(`its sealed fields hold ${key}.`);
    }
    opened[key] = fields[key];
  }
  // A field in clear beside `enc` would stand over the sealed one.
  for (const key of Object.keys(data)) {
    if (key === 'enc') continue;
    if (!ENVELOPE.has(key)) throw invalid(`a sealed job holds ${key} in clear.`);
    opened[key] = data[key];
  }
  return opened;
};

module.exports = { checkCodec, openJob, sealJob };
