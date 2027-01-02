# src/audit/CLAUDE.md — The audit log and the states of a message

The sinks in memory and of a logger are here, that of MongoDB in `./mongodb`. What is next, the
crypto-shredding of recipients and a hash chain, is in [ROADMAP.md](../../ROADMAP.md).

- **`AuditSink`**: `append(event, { transaction })`, append-only, an event written once by its
  deterministic `id`; sinks in memory, of a logger, and combined (`./audit`), and in MongoDB
  (`./mongodb`). The crypto-shredding of recipients is next.
- **The states and events of a message:** `queued → rendered → submitted → accepted → delivered |
  bounced | complained | failed | delivery_unknown`, with correlationId, tenantId, attempt, the
  provider's message id and the hashes of the payload and of the message; no recipient.
- **Those of the channels (2.0):** the states gain `sent`, `read` and `expired` (ranks 3.5, 4.5 and
  4, as the ranks of 1.2 are persisted); `DeliveryEvent` gains `sent`, `read`, `failed`, `expired`
  and `subscribed`, a required `channel` (`email` for the verifiers of 1.x) and
  `error?: { category, code }`. An inbound STOP is `unsubscribed`.
