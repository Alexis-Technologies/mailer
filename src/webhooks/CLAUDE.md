# src/webhooks/CLAUDE.md — The webhooks of the providers

`./webhooks` holds what the verifiers share, and each verifier is an entry of its own. Which entry
may require which is in [src/CLAUDE.md](../CLAUDE.md), "Subpaths, not a monorepo".

- **`DeliveryEvent`** (root types, 1.1), what `./webhooks` reads from a provider: one per message
  and recipient, its `id` the same on every redelivery, its `messageId` that of the receipt.
  `accepted`, `delivered`, `bounced` and `complained` are states of a message
  ([audit/CLAUDE.md](../audit/CLAUDE.md)); `rejected` is `failed` before any attempt; `deferred`
  keeps a message `accepted`; `opened`, `clicked` and `unsubscribed` are engagement, not states;
  `unknown` keeps the provider's `raw` record.
- **A shared `./webhooks` and an entry per provider (done in 2.0).** 1.1 put its fifteen
  verifiers in one entry (some 15 KB min+gzip), as fifteen more entries were fifteen more parts
  of the API for less than a kilobyte each. With the channels they come to some thirty, which a
  function that verifies one provider would pay for at its cold start, and 2.0 changes import
  paths anyway: `./webhooks` keeps what they share (the modules of `claimDelivery` and of the SNS
  verifier, and in its exports the replay store, `WebhookVerificationError` and the types)
  and each verifier is `./webhooks/<provider>` (`src/webhooks/<provider>/verifier.js`),
  named as its transport, with the names of its functions unchanged.
- **Not to repeat,** for the webhooks of the channels above all (read in the code of other libraries
  in October 2026, not reproduced): signatures compared with `===` (Vonage SMS, Plivo, Sinch), no
  window of time (Sinch, Plivo), a JWT checked without the hash of the body (Vonage), a body
  re-serialized before its HMAC (Sinch), and a check turned off by `NODE_ENV` (Novu's bridge); a
  status parser that maps an unknown event to `delivered` (@visulima/notification), or an accepted
  SMS always reported `sent`, never `queued` (@thinwrap/notifications).
