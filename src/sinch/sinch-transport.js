// Not ported: a transport of SMS over the Conversation API of Sinch, a message
// to one number: its sender and its expiry, the correlation id as the
// metadata its delivery receipts give back, and the receipt of the message
// Sinch took.

const { sendConverted } = require('../internal/api-steps.js');
const {
  channelFailure,
  InvalidMessageError,
  noIdReceipt,
} = require('../internal/channel/failure.js');
const { countSegments } = require('../internal/channel/segments.js');
const { ProviderTransport } = require('../internal/provider-transport.js');
const { RefusalError } = require('../internal/refusal.js');
const { verifyByGet } = require('../internal/verify.js');
const { createSinchConfig } = require('./config.js');
const { createSinchClient } = require('./http-client.js');

const PROVIDER = 'sinch';
// The limits of the SMS API of Sinch, which carries the channel: the reference
// of the Conversation API names neither, and a refusal of the channel comes to
// the callback alone.
const MAX_TEXT = 2000;
const MAX_TTL_SECONDS = 3 * 86_400;
const MAX_METADATA = 1024;
const MIN_TTL_SECONDS = 3;
const OWN_FIELDS = new Set(['app_id', 'recipient', 'message']);

const invalid = (message) => new InvalidMessageError(`Sinch: ${message}`);

const checkMessage = (message) => {
  if (message.channel !== 'sms') {
    throw new RefusalError(
      `Sinch: the transport sends SMS, not messages of ${message.channel ?? 'email'}.`,
    );
  }
  if (message.media !== undefined && message.media.length > 0) {
    throw new RefusalError('Sinch: an SMS carries no media.');
  }
  if (message.buttons !== undefined) throw new RefusalError('Sinch: an SMS carries no buttons.');
  if (message.text === undefined || message.text === '') throw invalid('an SMS needs a text.');
  if (message.text.length > MAX_TEXT) {
    throw invalid(`the text is more than ${MAX_TEXT} characters.`);
  }
};

const bodyOf = (message, config) => {
  checkMessage(message);
  const identity = { channel: 'SMS', identity: message.to.slice(1) };
  const body = {
    app_id: config.appId,
    recipient: { identified_by: { channel_identities: [identity] } },
    message: { text_message: { text: message.text } },
    // An app may have other channels, which an SMS does not fall to.
    channel_priority_order: ['SMS'],
  };
  const from = message.from ?? config.from;
  if (from !== undefined) body.channel_properties = { SMS_SENDER: from };
  if (message.priority === 'high') body.queue = 'HIGH_PRIORITY';
  if (message.expiresAt !== undefined) {
    const seconds = Math.ceil((message.expiresAt.getTime() - config.now()) / 1000);
    if (seconds < MAX_TTL_SECONDS) body.ttl = `${Math.max(MIN_TTL_SECONDS, seconds)}s`;
  }
  const correlationId = message.metadata?.correlationId;
  if (correlationId !== undefined && correlationId.length <= MAX_METADATA) {
    body.message_metadata = correlationId;
  }
  if (config.callbackUrl !== undefined) body.callback_url = config.callbackUrl;
  if (message.payload !== undefined) {
    const names = Object.keys(message.payload);
    for (let i = 0; i < names.length; i++) {
      const name = names[i];
      if (OWN_FIELDS.has(name)) throw invalid(`the payload cannot set ${name}.`);
      const value = message.payload[name];
      // Its properties go beside the sender, not in its place.
      body[name] = name === 'channel_properties' ? { ...body.channel_properties, ...value } : value;
    }
  }
  return body;
};

const receiptOf = (json, message) => {
  if (typeof json?.message_id !== 'string' || json.message_id === '') {
    return noIdReceipt('Sinch answered without the id of the message.', PROVIDER, 'sms');
  }
  return {
    successful: true,
    messageId: json.message_id,
    provider: PROVIDER,
    channel: 'sms',
    state: 'accepted',
    segments: countSegments(message.text).segments,
  };
};

// A transport of SMS over the Conversation API of Sinch.
class SinchTransport extends ProviderTransport {
  constructor(config) {
    super(PROVIDER, config, createSinchConfig, createSinchClient);
  }

  // Sends one SMS.
  send(message, options) {
    return sendConverted(message, options, {
      provider: PROVIDER,
      now: this.config.now,
      convert: (sent) => bodyOf(sent, this.config),
      request: (body, sendOptions) => this.httpClient.send(body, sendOptions),
      receiptOf: (answer) => receiptOf(answer.json, message),
      failureOf: (error) => channelFailure(PROVIDER, 'sms', error),
    });
  }

  // Checks the key, the project, the app and its region by reading the app.
  verify(options) {
    return verifyByGet(this, 'Sinch', this.httpClient.appUrl, options);
  }
}

module.exports = { SinchTransport };
