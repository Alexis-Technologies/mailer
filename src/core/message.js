// Ported from upyo v0.7.0 (packages/core/src/message.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee
// Also ported from unemail v0.7.0 (src/core/message.ts): `scheduledAt`,
// `tracking` and `metadata`, checked here rather than by each provider, the
// first and the last in internal/message-checks.js, which every channel shares.
// https://github.com/productdevbook/unemail — MIT, Copyright 2025 Wind

const { generateId } = require('./id.js');
const { parseAddress } = require('./address.js');
const { isAttachment } = require('./attachment.js');
const { resolveCalendarContent } = require('./calendar.js');
const { parseMessageId } = require('./message-id.js');
const { addListHeaders } = require('./list.js');
const { checkKey, checkMetadata, checkScheduledAt } = require('../internal/message-checks.js');
const { MailerTypeError } = require('./errors.js');

// Creates a new email Message based on the provided constructor
// parameters, its `channel` `email`.  This function provides a more convenient API for creating
// messages compared to constructing a Message object directly.
const createMessage = (constructor, options) => {
  const sender = checkAddress('sender', constructor.from);
  return {
    channel: 'email',
    sender,
    recipients: checkAddresses('recipient', constructor.to),
    ccRecipients: checkAddresses('CC', constructor.cc),
    bccRecipients: checkAddresses('BCC', constructor.bcc),
    replyRecipients: checkAddresses('reply-to', constructor.replyTo),
    attachments: checkAttachments(constructor.attachments, sender, options),
    subject: constructor.subject,
    content: constructor.content,
    priority: constructor.priority ?? 'normal',
    tags: ensureArray(constructor.tags),
    headers: addListHeaders(new Headers(constructor.headers ?? {}), constructor.list),
    idempotencyKey: constructor.idempotencyKey,
    tenantId: checkKey(constructor.tenantId, 'tenantId'),
    messageId:
      constructor.messageId === undefined || constructor.messageId === null
        ? undefined
        : checkMessageId('', constructor.messageId),
    date: checkDate(constructor.date),
    inReplyTo: checkMessageIds('in-reply-to ', constructor.inReplyTo),
    references: checkMessageIds('references ', constructor.references),
    calendar:
      constructor.calendar === undefined || constructor.calendar === null
        ? undefined
        : resolveCalendarContent(constructor.calendar),
    scheduledAt: checkScheduledAt(constructor.scheduledAt),
    tracking: checkTracking(constructor.tracking),
    metadata: checkMetadata(constructor.metadata),
  };
};

const throwTypeError = (message) => {
  throw new MailerTypeError(message, { code: 'ALX_ERR_INVALID_MESSAGE' });
};

// Normalizes an address and rejects one that could forge header fields.
//
// A transport that composes a message itself writes the address into a header
// field as given, so a carriage return or line feed in it would end that field
// and let the rest of the value appear as further fields.  The string form has
// always been rejected by parseAddress; the object form used to pass
// through unchecked.
const checkAddress = (label, address) => {
  const parsed =
    typeof address === 'string'
      ? (parseAddress(address) ??
        throwTypeError(`Invalid ${label} address: ${JSON.stringify(address)}`))
      : address;
  if (/[\r\n]/.test(parsed.address)) {
    throwTypeError(`Invalid ${label} address: ${JSON.stringify(parsed.address)}`);
  }
  if (parsed.name !== undefined && parsed.name !== null && /[\r\n]/.test(parsed.name)) {
    throwTypeError(`Invalid ${label} display name: it contains a carriage return or line feed.`);
  }
  return parsed;
};

// One address or several, none for `null` or `undefined`, each checked.
const checkAddresses = (label, value) => {
  const addresses = [];
  if (value === undefined || value === null) return addresses;
  if (!Array.isArray(value)) {
    addresses.push(checkAddress(label, value));
    return addresses;
  }
  for (const address of value) addresses.push(checkAddress(label, address));
  return addresses;
};

// One attachment or several, each a `File` (given a Content-ID on the domain
// of the sender) or an attachment object, each checked.
const checkAttachments = (value, sender, options) => {
  const attachments = [];
  for (const attachment of ensureArray(value)) {
    if (attachment instanceof File) {
      attachments.push(
        checkAttachment({
          inline: false,
          filename: attachment.name,
          content: attachment,
          contentType:
            attachment.type === undefined || attachment.type === null || attachment.type === ''
              ? 'application/octet-stream'
              : attachment.type,
          contentId: `${generateId('content-id', options?.generateId)}@${sender.address.replace(/^[^@]*@/, '')}`,
        }),
      );
    } else if (isAttachment(attachment)) {
      attachments.push(checkAttachment(attachment));
    } else {
      throwTypeError(`Invalid attachment: ${JSON.stringify(attachment)}`);
    }
  }
  return attachments;
};

// Rejects an attachment whose content type or content ID could forge header
// fields.
//
// A transport that composes MIME itself writes both into the part headers as
// given, so a carriage return or line feed in either would end that field and
// let the rest of the value appear as further fields.  An uploaded file's
// declared content type is routinely chosen by whoever uploaded it.
const checkAttachment = (attachment) => {
  if (/[\r\n]/.test(attachment.contentType)) {
    throwTypeError(`Invalid attachment content type: ${JSON.stringify(attachment.contentType)}`);
  }
  if (/[\r\n]/.test(attachment.contentId)) {
    throwTypeError(`Invalid attachment content ID: ${JSON.stringify(attachment.contentId)}`);
  }
  return attachment;
};

// Normalizes a message identifier, rejecting one that is not valid.
//
// A transport writes the identifier into a structured header field as given,
// without the RFC 2047 encoding that neutralizes a carriage return or line feed
// in a free-form value, so an invalid one has to be refused rather than
// repaired.
const checkMessageId = (label, id) => {
  return parseMessageId(id) ?? throwTypeError(`Invalid ${label}message ID: ${JSON.stringify(id)}`);
};

// Normalizes a list of message identifiers, preserving the difference between
// an absent list and an empty one: the first defers to a header supplied
// through MessageConstructor.headers, while the second suppresses it.
const checkMessageIds = (label, ids) => {
  if (ids === undefined || ids === null) return undefined;
  if (typeof ids === 'string') return [checkMessageId(label, ids)];
  const checked = [];
  for (const id of ids) checked.push(checkMessageId(label, id));
  return checked;
};

// Checks an origination date and copies it, so that a later mutation of the
// caller's `Date` cannot change what a retry sends.
const checkDate = (date) => {
  if (date === undefined || date === null) return undefined;
  const time = date instanceof Date ? date.getTime() : Number.NaN;
  if (Number.isNaN(time) || date.getUTCFullYear() < 1900) {
    throwTypeError(`Invalid date: ${JSON.stringify(date)}`);
  }
  return new Date(time);
};

const checkTracking = (tracking) => {
  if (tracking === undefined || tracking === null) return undefined;
  if (typeof tracking !== 'object' || Array.isArray(tracking)) {
    throwTypeError('Invalid tracking: it must be an object of `opens` and `clicks`.');
  }
  const checked = {};
  const keys = Object.keys(tracking);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (tracking[key] === undefined) continue;
    if (key !== 'opens' && key !== 'clicks') throwTypeError(`Invalid tracking field: ${key}`);
    if (typeof tracking[key] !== 'boolean') throwTypeError(`Invalid tracking.${key}: a boolean.`);
    checked[key] = tracking[key];
  }
  return Object.freeze(checked);
};

const ensureArray = (value) => {
  if (Array.isArray(value)) return value;
  return value === undefined || value === null ? [] : [value];
};

// The lists of addresses of a message and how its errors name them.
const ADDRESS_LISTS = [
  ['recipients', 'recipient'],
  ['ccRecipients', 'CC'],
  ['bccRecipients', 'BCC'],
  ['replyRecipients', 'reply-to'],
];

// Checks again what `createMessage` checks of a message already made, such
// as one a hook of `./hooks` gives in place of another: a copy with fields
// changed (`{ ...message, to }`) skips `createMessage`, and the transports
// that rely on it would write what it refuses.
const checkMessage = (message) => {
  checkAddress('sender', message.sender);
  for (const entry of ADDRESS_LISTS) {
    const field = entry[0];
    const label = entry[1];
    if (!Array.isArray(message[field])) throwTypeError(`Invalid ${field}: it must be an array.`);
    for (const address of message[field]) checkAddress(label, address);
  }
  if (!Array.isArray(message.attachments)) throwTypeError('Invalid attachments: not an array.');
  for (const attachment of message.attachments) {
    if (!isAttachment(attachment)) throwTypeError('Invalid attachment.');
    checkAttachment(attachment);
  }
  if (!(message.headers instanceof Headers)) throwTypeError('Invalid headers: not a Headers.');
  if (message.messageId !== undefined && message.messageId !== null) {
    checkMessageId('', message.messageId);
  }
  checkMessageIds('in-reply-to ', message.inReplyTo);
  checkMessageIds('references ', message.references);
  if (message.date !== undefined) checkDate(message.date);
  checkScheduledAt(message.scheduledAt);
  checkKey(message.tenantId, 'tenantId');
  checkTracking(message.tracking);
  checkMetadata(message.metadata);
};

module.exports = { checkAttachment, checkMessage, createMessage };
