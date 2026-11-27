// Not ported: the events of Maileroo's webhooks, signed with an HMAC of the
// raw body (https://maileroo.com/docs/api-reference/emails/webhooks).
// sently and unemail have no Maileroo webhook.

const {
  DAY_REPLAY_TTL_MS,
  WebhookVerificationError,
  bodyBytesOf,
  checkBodyHmac,
  claimDelivery,
  createEvent,
  dateOf,
  isRecord,
  observed,
  parseJsonOf,
  requireSecret,
  resolveUntimedOptions,
  splitNamedTags,
  stringListOf,
  stringOf,
} = require('../request.js');

// Maileroo signs no time: an event id is kept a day and an hour.
const TYPES = new Map([
  ['accepted', 'accepted'],
  ['delivered', 'delivered'],
  ['deferred', 'deferred'],
  ['failed', 'bounced'],
  ['rejected', 'rejected'],
  ['complained', 'complained'],
  ['opened', 'opened'],
  ['clicked', 'clicked'],
]);

const eventsOf = (payload) => {
  const data = isRecord(payload.event_data) ? payload.event_data : {};
  const type = TYPES.get(payload.event_type) ?? 'unknown';
  const reason = stringOf(data.reason) ?? stringOf(data.reject_reason);
  // Maileroo says neither whether a failure is permanent nor whether a
  // deferral is a bounce: a failure is of a kind not said, and a deferral
  // carries a soft bounce only when it gives its reason.
  let bounce = undefined;
  if (type === 'bounced') bounce = { kind: 'undetermined' };
  else if (type === 'deferred' && reason !== undefined) bounce = { kind: 'soft' };
  if (bounce !== undefined && reason !== undefined) bounce.diagnostic = reason;
  const { tags, metadata } = splitNamedTags(payload.tags);
  const recipients = stringListOf(data.to);
  const list = recipients.length > 0 ? recipients : [undefined];
  const events = [];
  for (let index = 0; index < list.length; index++) {
    events.push(
      createEvent({
        provider: 'maileroo',
        type,
        id: `${payload.event_id}:${index}`,
        // The reference of the message is the receipt's id.
        messageId: stringOf(payload.message_reference_id),
        recipient: list[index],
        occurredAt: dateOf(payload.event_time),
        bounce,
        reason,
        url: stringOf(data.original_url),
        tags,
        metadata,
        raw: payload,
      }),
    );
  }
  return events;
};

/**
 * Makes the verifier of Maileroo's webhooks: the HMAC-SHA256 of the body, in
 * hexadecimal in `x-maileroo-signature`.  Maileroo signs no time, so an event
 * is taken once by its id, kept a day and an hour.
 *
 * @param options `secret`; `replayStore`; `leaseMs` and `maxBodyBytes`.
 * @returns `{ verify(request) }`, which gives `{ events, commit, release }`.
 * @throws {TypeError} If the secret is missing.
 */
const createMailerooWebhookVerifier = (options = {}) => {
  const secret = requireSecret(
    options.secret,
    'secret is the signing secret of the Maileroo webhook.',
  );
  const common = resolveUntimedOptions(options);
  return {
    verify: observed(common, 'maileroo', async (request) => {
      const bytes = bodyBytesOf(request, common);
      checkBodyHmac(request, bytes, 'x-maileroo-signature', secret, 'Maileroo');
      const payload = parseJsonOf(bytes);
      if (!isRecord(payload) || typeof payload.event_id !== 'string') {
        throw new WebhookVerificationError('The body is not a Maileroo event.', {
          reason: 'payload',
        });
      }
      const entries = [{ key: `maileroo:${payload.event_id}`, events: eventsOf(payload) }];
      return claimDelivery(common, entries, {}, DAY_REPLAY_TTL_MS);
    }),
  };
};

module.exports = { createMailerooWebhookVerifier };
