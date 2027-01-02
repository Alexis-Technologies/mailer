// Not ported: the client of AWS End User Messaging SMS
// (https://docs.aws.amazon.com/pinpoint/latest/apireference_smsvoicev2/API_SendTextMessage.html),
// the JSON protocol of AWS signed with SigV4 at each attempt, and the
// categories of its errors by their type and reason: a number opted out is
// `opted-out`, a destination not verified in the sandbox `configuration`. The
// reasons are those of the model of the API (2022-03-31).

const { untilAborted } = require('../internal/until-aborted.js');
const { createApiClient } = require('../internal/api-client.js');
const { createSigV4Signer } = require('../internal/sigv4.js');

const SERVICE = 'sms-voice';
const TARGET = 'PinpointSMSVoiceV2';
// The reasons an account that is not set up for the send gives: its sandbox,
// its limits, its senders and the countries it may reach.
const CONFIGURATION_REASONS = new Set([
  'CHANNEL_NOT_ENABLED',
  'COUNTRY_NOT_ENABLED',
  'DESTINATION_COUNTRY_BLOCKED',
  'DESTINATION_COUNTRY_BLOCKED_BY_PROTECT_CONFIGURATION',
  'DESTINATION_PHONE_NUMBER_BLOCKED_BY_PROTECT_NUMBER_OVERRIDE',
  'DESTINATION_PHONE_NUMBER_NOT_VERIFIED',
  'INTERNATIONAL_SENDING_NOT_SUPPORTED',
  'INVALID_IDENTITY_FOR_DESTINATION_COUNTRY',
  'MESSAGE_TYPE_MISMATCH',
  'MONTHLY_SPEND_LIMIT_REACHED_FOR_TEXT',
  'NO_ORIGINATION_IDENTITIES_FOUND',
  'NUMBER_CAPABILITIES_MISMATCH',
  'PRICE_OVER_THRESHOLD',
  'REGISTRATION_NOT_COMPLETE',
  'RESOURCE_NOT_ACCESSIBLE',
  'RESOURCE_NOT_ACTIVE',
  'SENDER_ID_NOT_REGISTERED',
  'SENDER_ID_NOT_SUPPORTED',
  'SENDER_ID_REQUIRES_REGISTRATION',
]);
// The types of an error of the AWS JSON protocol.
const TYPES = new Map([
  ['ValidationException', 'validation'],
  ['ConflictException', 'validation'],
  ['ResourceNotFoundException', 'configuration'],
  ['AccessDeniedException', 'auth'],
  ['UnrecognizedClientException', 'auth'],
  ['InvalidSignatureException', 'auth'],
  ['ExpiredTokenException', 'auth'],
  ['ThrottlingException', 'rate-limit'],
  ['ServiceQuotaExceededException', 'rate-limit'],
  ['InternalServerException', 'server-error'],
]);
const RETRYABLE = new Set(['rate-limit', 'server-error']);

// The type of an error: the end of its `__type` (`com.amazonaws…#Throttling`).
const typeOf = (json, headers) => {
  // oxlint-disable-next-line no-underscore-dangle -- the field of the AWS JSON protocol
  const raw = json?.__type ?? headers.get('x-amzn-errortype') ?? '';
  const name = `${raw}`.split(':')[0];
  return name.slice(name.lastIndexOf('#') + 1);
};

// The field of the number: the API answers with destinationPhoneNumber, where
// its model and documentation have DestinationPhoneNumber.
const NUMBER_FIELD = /^destinationPhoneNumber$/i;

// Whether a validation names the number as the field it refused, which no
// reason of the API tells.
const isOfNumber = (fields) => {
  if (!Array.isArray(fields)) return false;
  for (let i = 0; i < fields.length; i++) {
    if (NUMBER_FIELD.test(fields[i]?.Name)) return true;
  }
  return false;
};

const categoryOf = (type, reason, json, status) => {
  if (reason === 'DESTINATION_PHONE_NUMBER_OPTED_OUT') return 'opted-out';
  if (CONFIGURATION_REASONS.has(reason)) return 'configuration';
  if (type === 'ValidationException' && isOfNumber(json?.Fields)) return 'invalid-recipient';
  return TYPES.get(type) ?? (status >= 500 ? 'server-error' : undefined);
};

// The category of an error of the SMS API of AWS.
const classifyAwsSms = (status, json, headers) => {
  const type = typeOf(json, headers);
  const reason = typeof json?.Reason === 'string' ? json.Reason : undefined;
  const category = categoryOf(type, reason, json, status);
  if (category === undefined) return undefined;
  return {
    category,
    retryable: RETRYABLE.has(category),
    code: `aws-sms.${reason ?? (type || `http_${status}`)}`,
  };
};

// The client of the SMS API, each attempt signed anew.
const createAwsSmsClient = (config) => {
  const sign = createSigV4Signer(config.region, SERVICE);
  const client = createApiClient(config, {
    id: 'aws-sms',
    label: 'AWS SMS',
    authorize: async (headers, request) => {
      // A provider of credentials that hangs ends with the attempt.
      const credentials =
        typeof config.credentials === 'function'
          ? await untilAborted(Promise.resolve().then(config.credentials), request.signal)
          : config.credentials;
      const signed = sign(
        request.url,
        { method: request.method, headers, body: request.body },
        credentials,
      );
      for (const entry of signed) headers.set(entry[0], entry[1]);
    },
    messageOf: (json) => {
      const message = json?.Message ?? json?.message;
      return typeof message === 'string' ? message : undefined;
    },
    classify: classifyAwsSms,
    // A 500 or a 502 may come once the SMS was taken, which no key dedupes
    // (C44): of unknown delivery; a 503 took nothing and is sent again.
    isAmbiguousStatus: (status) => status === 500 || status === 502,
  });
  const call = (action, body, options) =>
    client.request({
      url: `${config.baseUrl}/`,
      body: JSON.stringify(body),
      headers: {
        'Content-Type': 'application/x-amz-json-1.0',
        'X-Amz-Target': `${TARGET}.${action}`,
      },
      signal: options?.signal,
      onRetry: options?.onRetry,
      isIdempotent: options?.isIdempotent === true,
    });
  return { ...client, call };
};

module.exports = { classifyAwsSms, createAwsSmsClient };
