// Ported from upyo v0.7.0 (packages/jmap/src/message-converter.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const { resolveCalendarContent } = require('../core/calendar.js');
const { toAsciiAddress } = require('../core/address.js');
const { parseMessageId } = require('../core/message-id.js');
const { MailerRangeError, MailerTypeError } = require('../core/errors.js');

// Formats an Upyo Address to JMAP email address format.
const formatAddress = (address) => {
  const result = {
    email: toAsciiAddress(address.address),
  };

  if (address.name) {
    return { ...result, name: address.name };
  }

  return result;
};

// Gets priority headers based on message priority.
const getPriorityHeaders = (priority) => {
  switch (priority) {
    case 'high':
      return [
        { name: 'X-Priority', value: '1' },
        { name: 'Importance', value: 'high' },
      ];
    case 'low':
      return [
        { name: 'X-Priority', value: '5' },
        { name: 'Importance', value: 'low' },
      ];
    default:
      return [];
  }
};

// Header field names that must not be written as a raw header property.
//
// RFC 8621 §4.6 forbids two properties representing the same header field, and
// the `Email` here already carries a structured property for each of these.
// `Bcc` matters most: it travels in the submission envelope, so writing it into
// the message would disclose recipients meant to stay hidden.  `Content-*`
// belongs on an `EmailBodyPart` rather than on the `Email`.
const structuredHeaders = new Set([
  'bcc',
  'cc',
  'from',
  'mime-version',
  'reply-to',
  'subject',
  'to',
]);

// Extracts the custom headers of a message, dropping those the `Email` object
// expresses through a structured property of its own.
const extractCustomHeaders = (message) => {
  const headers = [];

  for (const entry of message.headers.entries()) {
    const name = entry[0];
    const value = entry[1];
    const lowered = name.toLowerCase();
    if (structuredHeaders.has(lowered) || lowered.startsWith('content-')) {
      continue;
    }
    if (/[\r\n]/.test(value)) {
      throw new MailerTypeError(
        `Header field ${name} must not contain a carriage return or line feed.`,
        { code: 'ALX_ERR_INVALID_MESSAGE' },
      );
    }
    headers.push({ name, value });
  }

  return headers;
};

// Builds body structure for the message content.
const buildBodyStructure = (message, uploadedBlobs) => {
  const bodyValues = {};
  const parts = [];

  // The bodies are tested for presence rather than for content, the way the
  // SMTP composer does.  An empty string is a body the caller asked for, and
  // dropping it would leave a scheduling message with the calendar as its only
  // part, which RFC 6047 §2.1 asks not to happen: a recipient whose client
  // knows nothing about scheduling would then see nothing at all.  An
  // undefined one is not a body: `createMessage()` passes `content` through
  // unchecked and `Message` is structural, so it can arrive that way, and it
  // must not become a `bodyValues` entry holding a non-string.

  // Text part (charset is inferred from bodyValues, not specified with partId)
  if ('text' in message.content && message.content.text !== undefined) {
    bodyValues['text'] = { value: message.content.text };
    parts.push({ partId: 'text', type: 'text/plain; charset=utf-8' });
  }

  // HTML part
  if ('html' in message.content && message.content.html !== undefined) {
    bodyValues['html'] = { value: message.content.html };
    parts.push({ partId: 'html', type: 'text/html; charset=utf-8' });
  }

  // Calendar part, last so that a client which schedules prefers it over the
  // prose describing the same appointment (RFC 2046 §5.1.4).
  if (message.calendar !== undefined && message.calendar !== null) {
    // Re-validated rather than trusted: `Message` is a structural interface,
    // and the method is written into a `Content-Type` parameter.
    const calendar = resolveCalendarContent(message.calendar);
    bodyValues['calendar'] = { value: calendar.content };
    parts.push({
      partId: 'calendar',
      // RFC 8621 §4.1.4 describes `type` as the media type without parameters,
      // and offers no property for the `method` RFC 6047 §2.4 requires.  The
      // two ways of supplying it were measured against Stalwart: writing the
      // field as `header:Content-Type` makes it emit that field *and* a
      // derived one, so the part arrives with two `Content-Type` fields, while
      // parameters on `type` are passed through and yield a single correct
      // field.  The charset is left to the server, which appends its own and
      // would otherwise duplicate the parameter.
      type: `text/calendar; method=${calendar.method}`,
    });
  }

  const contentPart = buildContentPart(parts, bodyValues);

  // Separate inline and regular attachments
  const inlineParts = buildInlineAttachmentParts(message.attachments, uploadedBlobs);
  const attachmentParts = buildAttachmentParts(message.attachments, uploadedBlobs);

  // If there are inline attachments, wrap content in multipart/related
  const mainBodyPart =
    inlineParts.length > 0
      ? { type: 'multipart/related', subParts: [contentPart, ...inlineParts] }
      : contentPart;

  // If there are regular attachments, wrap in multipart/mixed
  const bodyStructure =
    attachmentParts.length > 0
      ? { type: 'multipart/mixed', subParts: [mainBodyPart, ...attachmentParts] }
      : mainBodyPart;

  return { bodyStructure, bodyValues };
};

// Builds the part of the bodies of a message.
const buildContentPart = (parts, bodyValues) => {
  // Simple single-part message
  if (parts.length === 1) return parts[0];
  // multipart/alternative for text + HTML
  if (parts.length > 1) return { type: 'multipart/alternative', subParts: parts };
  // Fallback to empty text
  bodyValues['text'] = { value: '' };
  return { partId: 'text', type: 'text/plain; charset=utf-8' };
};

// Build inline attachment parts from uploaded blobs.
const buildInlineAttachmentParts = (attachments, uploadedBlobs) => {
  const parts = [];

  for (const attachment of attachments) {
    const blobId = uploadedBlobs.get(attachment);
    if (!blobId) continue;

    if (attachment.inline) {
      parts.push({
        type: attachment.contentType,
        blobId,
        name: attachment.filename,
        disposition: 'inline',
        cid: attachment.contentId,
      });
    }
  }

  return parts;
};

// Build regular attachment parts from uploaded blobs.
const buildAttachmentParts = (attachments, uploadedBlobs) => {
  const parts = [];

  for (const attachment of attachments) {
    const blobId = uploadedBlobs.get(attachment);
    if (!blobId) continue;

    if (!attachment.inline) {
      parts.push({
        type: attachment.contentType,
        blobId,
        name: attachment.filename,
        disposition: 'attachment',
      });
    }
  }

  return parts;
};

// Converts an Upyo Message to JMAP Email/set create format.
const convertMessage = (message, draftMailboxId, uploadedBlobs) => {
  const { bodyStructure, bodyValues } = buildBodyStructure(message, uploadedBlobs);

  const identity = resolveIdentity(message);

  // RFC 8621 §4.6 allows only individual `header:Name` properties on create,
  // never the `headers` list, and forbids a raw header that duplicates a
  // structured property.
  const headerProperties = {};
  for (const { name, value } of getPriorityHeaders(message.priority)) {
    headerProperties[`header:${name}`] = value;
  }
  for (const { name, value } of extractCustomHeaders(message)) {
    if (identity.owned.has(name.toLowerCase())) continue;
    headerProperties[`header:${name}`] = value;
  }

  const email = {
    mailboxIds: { [draftMailboxId]: true },
    from: [formatAddress(message.sender)],
    subject: message.subject,
    bodyStructure,
    bodyValues,
    ...(message.recipients.length > 0 && {
      to: formatAddresses(message.recipients),
    }),
    ...(message.ccRecipients.length > 0 && {
      cc: formatAddresses(message.ccRecipients),
    }),
    ...(message.bccRecipients.length > 0 && {
      bcc: formatAddresses(message.bccRecipients),
    }),
    ...(message.replyRecipients.length > 0 && {
      replyTo: formatAddresses(message.replyRecipients),
    }),
    ...identity.properties,
    ...headerProperties,
  };

  return email;
};

const formatAddresses = (addresses) => {
  const formatted = [];
  for (const address of addresses) formatted.push(formatAddress(address));
  return formatted;
};

const checkMessageIds = (ids) => {
  const checked = [];
  for (const id of ids) checked.push(checkMessageId(id));
  return checked;
};

// Works out the identity and threading properties of an `Email` from the typed
// fields of a message.
//
// A field the message leaves unset is not owned, so a header supplied through
// Message.headers still reaches the server, and the server falls back
// to generating an identifier and a date of its own.  A threading field set to
// an empty list is owned but writes no property, which suppresses such a
// header.
const resolveIdentity = (message) => {
  const owned = new Set();
  const properties = {};

  if (message.priority !== 'normal') {
    owned.add('x-priority');
    owned.add('importance');
  }
  if (message.messageId !== undefined && message.messageId !== null) {
    owned.add('message-id');
    properties.messageId = [checkMessageId(message.messageId)];
  }
  if (message.date !== undefined && message.date !== null) {
    owned.add('date');
    properties.sentAt = formatSentAt(message.date);
  }
  if (message.inReplyTo !== undefined && message.inReplyTo !== null) {
    owned.add('in-reply-to');
    if (message.inReplyTo.length > 0) {
      properties.inReplyTo = checkMessageIds(message.inReplyTo);
    }
  }
  if (message.references !== undefined && message.references !== null) {
    owned.add('references');
    if (message.references.length > 0) {
      properties.references = checkMessageIds(message.references);
    }
  }

  return { properties, owned };
};

// Checks a message identifier a message carries.
//
// `createMessage()` validates these, but `Message` is a structural type that a
// caller can build without it.
const checkMessageId = (id) => {
  const parsed = parseMessageId(id);
  if (parsed === undefined) {
    throw new MailerTypeError(`Invalid message ID: ${JSON.stringify(id)}`, {
      code: 'ALX_ERR_INVALID_MESSAGE',
    });
  }
  return parsed;
};

// Formats a date as the RFC 3339 date-time JMAP calls a `Date`.
//
// RFC 8620 §1.4 omits a fractional-seconds part that is zero, which
// `Date.toISOString()` always writes.
const formatSentAt = (date) => {
  const time = date instanceof Date ? date.getTime() : Number.NaN;
  if (Number.isNaN(time)) {
    throw new MailerTypeError(`Invalid date: ${JSON.stringify(date)}`, {
      code: 'ALX_ERR_INVALID_MESSAGE',
    });
  }
  const year = date.getUTCFullYear();
  if (year < 1 || year > 9999) {
    throw new MailerRangeError(`Year out of range for an RFC 3339 date: ${year}`, {
      code: 'ALX_ERR_UNSUPPORTED',
    });
  }
  return date.toISOString().replace('.000Z', 'Z');
};

module.exports = {
  formatAddress,
  getPriorityHeaders,
  extractCustomHeaders,
  buildBodyStructure,
  convertMessage,
};
