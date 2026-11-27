// Not ported: an attachment of a stream, read once and held, since a message
// may be read more than once (a DKIM signature, a retry, another transport of a
// pool) and a stream cannot be.

const { joinChunks } = require('../internal/body.js');
const { checkMaxBytes, createAttachment } = require('./attachment.js');
const { DEFAULT_TYPE, extensionOfType, typeOfFilename } = require('./mime-types.js');
const { MailerTypeError, MailerRangeError } = require('../core/errors.js');
const { untilAborted } = require('../internal/until-aborted.js');

/**
 * Makes an attachment of what a stream gives, read now.
 *
 * @param source A Node.js `Readable`, a web `ReadableStream` or another async
 * iterable of bytes.
 * @param options `maxBytes` (25 MiB) and `signal`, and the fields of the
 * attachment: by default `attachment.bin` and the type of its extension.
 * @returns The attachment, its content in memory.
 * @throws {TypeError} If the source is not an async iterable of bytes, or a
 * field is invalid.
 * @throws {RangeError} If it gives more than `maxBytes`.
 */
const fromStream = async (source, options = {}) => {
  const maxBytes = checkMaxBytes(options.maxBytes);
  if (
    source === undefined ||
    source === null ||
    typeof source[Symbol.asyncIterator] !== 'function'
  ) {
    throw new MailerTypeError('fromStream() needs an async iterable of bytes.', {
      code: 'ALX_ERR_INVALID_ARGUMENT',
    });
  }
  options.signal?.throwIfAborted();
  const chunks = [];
  let sizeBytes = 0;
  const iterator = source[Symbol.asyncIterator]();
  try {
    for (;;) {
      // A source that gives nothing for a while still hears the abort.
      const step = await untilAborted(iterator.next(), options.signal);
      if (step.done) break;
      const chunk = step.value;
      if (!(chunk instanceof Uint8Array)) {
        throw new MailerTypeError(
          'fromStream() reads bytes; a stream of text needs no encoding set.',
          { code: 'ALX_ERR_INVALID_ARGUMENT' },
        );
      }
      sizeBytes += chunk.byteLength;
      if (sizeBytes > maxBytes) {
        throw new MailerRangeError(`The stream gives more than ${maxBytes} bytes.`, {
          code: 'ALX_ERR_LIMIT_EXCEEDED',
        });
      }
      chunks.push(chunk);
    }
  } catch (error) {
    // The source is told to stop, as a for await would tell it; what its
    // return() throws is not the failure of the read.
    Promise.resolve(iterator.return?.()).catch(() => {});
    throw error;
  }
  const filename = `attachment.${extensionOfType(DEFAULT_TYPE)}`;
  return createAttachment(options, joinChunks(chunks, sizeBytes), {
    filename,
    contentType: typeOfFilename(options.filename ?? filename),
  });
};

module.exports = { fromStream };
