// Ported from upyo v0.7.0 (packages/smtp/src/envelope.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const { isEmailAddress, toAsciiAddress } = require('../core/address.js');

/**
 * Error produced when an effective SMTP envelope is invalid.
 */
class SmtpEnvelopeValidationError extends TypeError {
  /**
   * Creates an SMTP envelope validation error.
   *
   * @param message A description of the invalid envelope.
   * @param options `cause`.
   */
  constructor(message, options = {}) {
    super(message, options);
    this.name = 'SmtpEnvelopeValidationError';
  }
}

// The addresses of To, Cc and Bcc, in that order.
const recipientAddresses = (message) => {
  const addresses = [];
  for (const recipient of message.recipients) addresses.push(recipient.address);
  for (const recipient of message.ccRecipients) addresses.push(recipient.address);
  for (const recipient of message.bccRecipients) addresses.push(recipient.address);
  return addresses;
};

/**
 * Resolves and validates the SMTP envelope for a message.
 *
 * @param message The message that supplies fields without an override.
 * @param override Optional sender and recipient overrides.
 * @returns The validated effective SMTP envelope.
 * @throws {SmtpEnvelopeValidationError} If the override or any effective
 * address is invalid, or if the effective recipient list is empty.
 * @internal
 */
const resolveSmtpEnvelope = (message, override) => {
  if (
    override !== undefined &&
    (override === null || typeof override !== 'object' || Array.isArray(override))
  ) {
    throw new SmtpEnvelopeValidationError('SMTP envelope options must be an object.');
  }

  const from = override?.from === undefined ? message.sender.address : override.from;
  if (from !== null && !isEmailAddress(from)) {
    throw new SmtpEnvelopeValidationError(
      'SMTP envelope sender must be a valid email address or null.',
    );
  }

  const recipients = override?.to === undefined ? recipientAddresses(message) : override.to;
  if (!Array.isArray(recipients)) {
    throw new SmtpEnvelopeValidationError('SMTP envelope recipients must be an array.');
  }
  if (recipients.length === 0) {
    throw new SmtpEnvelopeValidationError('SMTP envelope must contain at least one recipient.');
  }

  for (let index = 0; index < recipients.length; index++) {
    if (!isEmailAddress(recipients[index])) {
      throw new SmtpEnvelopeValidationError(
        `SMTP envelope recipient at index ${index} must be a valid email address.`,
      );
    }
  }

  return toAsciiEnvelope({ from, to: recipients });
};

/**
 * Checks a path right before it goes between the angle brackets of `MAIL FROM`
 * or `RCPT TO`, whatever validated it before: outside a quoted local part it
 * may hold no "<", ">", space or control character, any of which would end
 * the path and let the rest of the address pass as ESMTP parameters.
 *
 * @param path The reverse- or forward-path, `''` for the null sender.
 * @throws {SmtpEnvelopeValidationError} If the path could end the command's
 * path early.
 * @internal
 */
const checkSmtpPath = (path) => {
  let isQuoted = path.charCodeAt(0) === 0x22;
  let isEscaped = false;
  for (let i = isQuoted ? 1 : 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    const isControl = code < 0x20 || code === 0x7f;
    const endsPath = !isQuoted && (code === 0x20 || code === 0x3c || code === 0x3e);
    if (isControl || endsPath) {
      throw new SmtpEnvelopeValidationError(
        'SMTP envelope address must not contain "<", ">", a space or a control character.',
      );
    }
    if (isEscaped) isEscaped = false;
    else if (isQuoted && code === 0x5c) isEscaped = true;
    else if (isQuoted && code === 0x22) isQuoted = false;
  }
};

const hasNonAscii = (text) => {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) return true;
  }
  return false;
};

/**
 * Tells whether an envelope carries an address beyond ASCII, which needs the
 * SMTPUTF8 extension (RFC 6531).
 *
 * @internal
 */
const hasNonAsciiAddress = (envelope) => {
  if (envelope.from !== null && hasNonAscii(envelope.from)) return true;
  for (let i = 0; i < envelope.to.length; i++) {
    if (hasNonAscii(envelope.to[i])) return true;
  }
  return false;
};

/**
 * Writes the domains of an envelope as A-labels where the local part is ASCII
 * (`toAsciiAddress`), so that only a local part beyond ASCII asks for SMTPUTF8.
 *
 * @param envelope A validated envelope.
 * @returns A new envelope.
 * @internal
 */
const toAsciiEnvelope = (envelope) => {
  const to = [];
  for (let i = 0; i < envelope.to.length; i++) to.push(toAsciiAddress(envelope.to[i]));
  return {
    ...envelope,
    from: envelope.from === null ? envelope.from : toAsciiAddress(envelope.from),
    to,
  };
};

module.exports = {
  SmtpEnvelopeValidationError,
  checkSmtpPath,
  hasNonAsciiAddress,
  resolveSmtpEnvelope,
  toAsciiEnvelope,
};
