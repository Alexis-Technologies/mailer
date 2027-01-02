# src/queue/CLAUDE.md — The queue

A driver-neutral contract, its worker and a memory queue. Its drivers are `./bullmq` and, over
`src/internal/polling-driver.js`, `./mongodb` and the memory queue. What a worker of an older
version reads byte for byte is in [src/CLAUDE.md](../CLAUDE.md), "The contract of the root entry".

## The contract

Types of the root with no code, so that `./queue`, `./bullmq`, `./audit` and a store's driver share
them without requiring each other:

- **`QueueDriver`**: `enqueue`, `enqueueMany`, `consume(handler) → QueueConsumer`; a
  `QueueHandler` makes of each run of a job a `QueueOutcome` (`ack`, `retry` after a delay,
  `fail`, `release` without spending the attempt), and never throws. BullMQ is a driver
  (`./bullmq`); a store that lends its jobs (an outbox) is a **`QueueSource`** (`reserve`,
  `extend`, `ack`, `retry`, `fail`, `release`, fenced by the token of the lease), which
  `createPollingDriver` (`src/internal/polling-driver.js`) makes a driver of, as it does the
  memory queue. The queue retries, not the transport: a worker's chain has `retries: 1` and no
  `RetryTransport`.
- **A job** (`./queue`): JSON, a template with its context or content rendered already, its id
  a UUID of namespace, tenant and `idempotencyKey` (and the channel, for a job of a channel),
  and a SHA-256 of all but `enqueuedAt` that tells a duplicate from a key used again. An email
  job is `v: 1` with its Message-ID and Content-IDs fixed (derived from the id under a key of
  the caller's); a job of a channel is `v: 2` (see "One queue").

## One queue

One core (`job.js`, `parse.js`, `handler.js`, `queue.js`) with a strategy per kind of job
(`email-job.js`, `channel-job.js`, picked by `strategies.js`); the API has no `Mail` (`createQueue`,
`createJobHandler`, `prepareJob`, `parseJob`, `QueueError`, `JobData`). The email job stays `v: 1`
byte for byte, named `mail`. A job of a channel is `v: 2`, checked by `createChannelMessage` when
enqueued (E.164 by the queue's `defaultCountry`), its id seeded `ns\0tenant\0key\0channel`, named by
its channel (which `channelOfJob` reads of a sealed one), its `channel` sealed with the rest and
never in `ENVELOPE`, so that a worker of 1.2 releases it as `unsupported_version`; its template
renders `text` (the subject is a push's title), WhatsApp's template is `providerTemplate`, media are
URLs, ids, bytes or refs `resolveAttachment` resolves, and a receipt with `state: 'sent'` adds the
audit state `sent`. The channels take a queue of their own (another `queueName`, another collection
of the outbox), a rule of the docs, not of the code.

## Decisions

- **BullMQ is one driver, not the base:** it ties the queue to Redis/Valkey; the MongoDB outbox
  gives a queue with no new infrastructure.
- `delete` stays on `jobOptions` in `src/queue/queue.js`: `prepareJob` spreads them over their
  defaults, so a key set to `undefined` would override a default where a missing one does not.
- **Thrown codes that are persisted too, a temporary exception until 3.0:** the six codes
  `parseJob` throws in a `QueueError` (`queue.invalid_job`, `queue.unsupported_version`,
  `queue.hash_mismatch`, `queue.signature_invalid`, `queue.codec_missing`,
  `queue.codec_failed`) are also the codes of a job's failure in a store and the audit; 3.0
  gives the thrown error an `ALX_ERR_QUEUE_*` code of its own and leaves the failure its code.
  The codes that were only thrown took the prefix in 2.0: `ALX_ERR_QUEUE_KEY_REUSED` (was
  `queue.key_reused`) and `ALX_ERR_TEMPLATE_NOT_FOUND`, `_RENDER` and `_LOAD` (were
  `MAILER_TEMPLATE_*`).
- **Not to repeat** (read in the code of other libraries in October 2026, not reproduced): a worker
  that sends every channel again when one failed, and a reservation that never expires
  (@visulima/notification, the latter in its unstorage queue).
