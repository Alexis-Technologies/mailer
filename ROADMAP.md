# Roadmap

The direction of mailer, what of it is done, and the decisions it stands on. The plan of the
channels in stages, 2.0 to 2.2, is [PLAN-channels.md](PLAN-channels.md).

From the comparison of 14 Node.js email libraries (`docs/comparison.json`, 2026-10-07). The market
is not short of providers or SMTP clients; it is empty in the reliability layer. P0 is required for
a first release, P1 for an advantage over the alternatives, P2 after the first release.

**Phase 0, contracts.** The message and its builder, `Transport`, `QueueDriver`, `AuditSink`, the
model of states and events. `tenantId` is in the context from the start.

**Phase 1, reliable sending (P0).**

- **The transport of its own** (done, ported from upyo 0.7.0; its known bugs are in `BUGS.md`,
  "Code ported from upyo"): the MIME builder; the SMTP client (pool, STARTTLS with `requireTls`,
  not RFC 8689 REQUIRETLS, AUTH PLAIN/LOGIN/XOAUTH2, DSN, PIPELINING); DKIM (RSA-SHA256, Ed25519);
  SES v2 over `fetch` with SigV4; seven more HTTP providers and JMAP. 1.1 added sendmail and ten
  providers.
- **A persistent queue:** the outbox in MongoDB (transactional outbox, no Redis needed) and a
  BullMQ driver (Valkey) for throughput and delays; priorities (auth codes before newsletters).
  (Done in 1.2: `./queue`, `./bullmq` and `./mongodb`, the outbox as a `QueueSource` with its
  audit sink and idempotency store, and the memory queue.)
- **The audit log** of every state, with a keyed HMAC plus an encrypted block for the recipient
  (crypto-shredding), so the right to erasure does not fight an append-only log. 3–6 records per
  message; optional hash chain for tamper evidence. (Partly done in 1.2: `./audit` and the
  MongoDB sink, events with no recipient; the crypto-shredding and the hash chain are next.)
- **Idempotency:** a deterministic key (tenant + purpose + recipient + window) deduplicated in the
  outbox. At least once with deduplication, never a promise of exactly once. A provider without an
  idempotency key (SES) leads to `delivery_unknown` and reconciliation from events, not to a blind
  retry. `./idempotency` (1.1) reserves keys in a store of `reserve`, `complete` and `release`;
  `createMongoIdempotencyStore` (1.2) is that store in MongoDB, and `redelivered:
  'delivery_unknown'` of the worker stops a blind retry where no key is taken.
- **Errors classified:** permanent (5xx, rejected address) are not retried; temporary ones are,
  with jitter and `Retry-After`, under an attempt limit.
- **The correctness suite:** golden `.eml` files, DKIM checked by an independent verifier in CI,
  fuzzing of header injection, `multipart/related`, dot-stuffing and IDN. The reference must be
  external: tests that only pin the library's own output prove nothing (sently's "RFC" tests pin a
  wrong result).

**Phase 2, a closed loop (P1).** Webhooks of the providers into the one event model, with the
signature mandatory and replay protection (done in 1.1: `./webhooks`, fifteen providers); a
suppression list per tenant and stream, checked before a message is queued, with a bypass policy
for transactional mail (password reset, MFA); failover over a pool of providers with health, a
circuit breaker with a single probe in half-open, and no switch after an ambiguous "submitted"
without an idempotency key (`./pool` has strategies and failover, `./breaker` of 1.1 takes a
failing provider out of it; no health checks yet); OpenTelemetry spans and metrics (time in
queue, attempts, failure rate per provider, outbox size; `./otel` covers sends); token-bucket rate
limits per provider and per tenant (SES quotas; `./ratelimit` of 1.1, by any key, with a
store of buckets that processes share).

**Phase 3, multi-tenant (P1–P2).** Provider credentials per tenant (bring your own SES), domains and
DKIM per tenant, quotas; List-Unsubscribe one-click (RFC 8058, done in 1.1) and the split between
transactional and bulk mail (tenants in turn and a pause per tenant in 1.2); scheduled sending as a
queue delay (done in 1.2, `scheduledAt`; 1.1 schedules through the providers that can); a `Renderer`
interface with an optional React Email adapter (no template engine of its own; done in 1.1,
`./render`); more providers (done in 1.1).

## The channels (2.0 to 2.2)

From the comparison of 11 Node.js libraries of SMS, chat apps and push
(`docs/comparison-channels.json`, 2026-10-22): the market is not short of providers or SDKs; it is
thin in delivery receipts across channels, fallback on the outcome and a record of what happened,
which is the layer this package has for email.

- **2.0:** the contracts of the channels (`src/CLAUDE.md`); the names of observability without
  `email` (metrics `mailer.message.*` with `mailer.channel`, log events `message.*`, audit events
  `message.<state>`); `./webhooks/<provider>`; `./channels` (the builder, phone numbers, segments,
  escaping) and `./router`; the decorators on channel messages, phone numbers redacted with
  addresses; and nineteen providers: SMS (`./twilio`, `./vonage`, `./infobip`, `./sinch`,
  `./aws-sms` on AWS End User Messaging; `./turbosms`, `./alphasms` and `./smsclub` for Ukraine),
  RCS (`./rbm`), `./meta` (WhatsApp, Messenger, Instagram: one Graph client, one window),
  `./telegram`, `./viber`, `./slack`, `./discord`, `./teams`, `./google-chat`, `./fcm`, `./apns` and
  `./webpush`.
- **2.1, a closed loop:** the webhooks of the channels, signature mandatory; one `./suppression`
  for email and the channels, checked before a message is queued, with a bypass for
  transactional messages (one-time codes); the 24-hour window of Meta; `./fallback` between
  channels and email on refusal or `not-on-channel`, never after a send of unknown outcome
  without an idempotency key; rate limits per channel (Telegram about 30 a second and 1 a second
  per chat, Slack about 1 a second per channel, Discord's buckets from `X-RateLimit-*`).
  Not to repeat (@visulima/notification, read in its code in October 2026, not reproduced): a
  suppressed or deduplicated send reported as a success, which stops the fallback to the next
  channel.
- **2.2:** the stores of suppression and of the window in `./mongodb`; the crypto-shredding of
  recipients in `./audit`, addresses and numbers together; the fallback on no receipt within a
  deadline.

## Decisions

Those about one part of the code are in the `CLAUDE.md` of its folder (the port of upyo and the
providers in `src/`, BullMQ in `src/queue/`, the entries of `src/webhooks/` and `src/templates/`).

- **The channels in mailer, in a major.** They were planned as `@alexify/messenger`; one package
  shares the queue, the audit, the suppression list and the fallback across email and the other
  channels. 2.0 rather than 1.3: staying additive would have made two families of every name
  (metrics, log and audit events) and two queue APIs, for the sake of semver. What is persisted
  keeps its bytes across the major whatever semver allows: the email job v1, its id, hash and
  MAC, its Message-ID, the ids of audit events and the ranks of states.

## Out of scope

Inbound mail, and inbound messages of the channels beyond an opt-out and the window they open;
unofficial clients (WhatsApp Web, signal-cli); quiet hours; the management APIs of the providers
(domains, templates, statistics, sender registration, template approval, buying numbers), which
their dashboards and SDKs cover.

## To check before designing

Whether Fly.io restricts outgoing SMTP (it would make HTTP-first a requirement).
