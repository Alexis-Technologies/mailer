# src/internal/CLAUDE.md — The private modules the subpaths share

Not in the exports map, so free to change. The contract they serve, the ports and the conventions
are in [src/CLAUDE.md](../CLAUDE.md); the messages of the channels in
[channel/CLAUDE.md](channel/CLAUDE.md).

## Layout

```
the request layer
  http.js               the retry loop of every HTTP provider
  api-client.js         the client of a provider's API, for every HTTP provider but JMAP
  api.js                the conversions of an email the providers of 1.1 share
  api-steps.js          what a provider of any channel shares of them: a send, a batch, a credential
  provider-transport.js the base of the transports of 1.1
  body.js               the body of a response, read within a bound
  unsent.js  delivery-unknown.js   what never left, and what may have been taken
  config.js  validate-ssl.js  loopback.js   the checks of the options of a provider
  verify.js             verify(), one authenticated read
  public-url.js  guarded-fetch.js  the check of a URL given by a user (./attachments, Web Push) and
                        its request, whose socket checks the address it connects to
  http2.js              a fetch over node:http2, for APNs
tokens and signatures
  sigv4.js              the services of AWS
  jwt.js  google-auth.js  client-credentials.js   tokens of the channels (the last: Teams, Sinch)
  token-cache.js  token-failure.js   a token shared until near its end, and its refusal
receipts
  provider.js  refusal.js  email-only.js
  delivery-failure.js   a failure that carries its classification
fields of a message
  message-checks.js     which every channel shares
  headers.js  raw.js  schedule.js  tracking.js  base64.js  uuid.js
decorators
  gate.js  decorator.js  options.js  capabilities.js
  callback.js           a function of the application that throws, told and not thrown
decorators and the queue
  backoff.js  thrown.js  programmer-error.js  fingerprint.js  canonical-json.js  json.js  path.js
the queue and its drivers
  polling-driver.js     the driver of a QueueSource
  queue-options.js  priority.js  heap.js  settle.js
  job-channel.js        the channel of a job without opening it (./bullmq, the spans of a worker)
logs and instrumentation
  log.js  warn.js  redact.js  redact-addresses.js
  diagnostics.js        the channels of node:diagnostics_channel
waits and batches
  abort.js  until-aborted.js  sleep.js  iterate.js  batch.js
channel/                the messages of the channels (its own CLAUDE.md)
```

## The request layer

- **The HTTP clients are this package's, the API of each provider upstream's.** The fixes 24 to 39
  had to land in seven copies of the same client, and one missed a copy (Mailtrap, bug 29), so since
  1.1 the clients of SES, Resend, SendGrid, Mailgun, Maileroo, Lettermint, Plunk and Mailtrap are
  their requests over `createApiClient` (`src/internal/api-client.js`), as those of 1.1 are, SES's
  SigV4 signature the `authorize` of each attempt: what stays upstream's is the provider's side (its
  authorization, the messages it is read for, what its 2xx must hold, its error classes), passed in
  as hooks. Their public errors (`SendGridApiError`…) extend `ProviderApiError` with the names,
  arguments and fields of 1.0, and the transports build their receipts with `providerFailure`. JMAP,
  with its session, keeps its own client; `tests/unit/api.test.js` fails when another provider calls
  `requestWithRetry` on its own. The transports of 1.1 extend `ProviderTransport`
  (`src/internal/provider-transport.js`).
- **Deno's `fetch` sends a request again** when a reused HTTP/1.1 connection closes before its
  answer (hyper retries it), so a message the provider took may go twice where Node and Bun
  report it as `deliveryUnknown`; upstream streamed the JMAP bodies against it (bug 81), and the
  HTTP providers always sent a buffer. A streamed body or a client that keeps no idle connection
  stops it. The docs give Deno users a `fetch` on `Deno.createHttpClient({ poolMaxIdlePerHost:
  0 })` (known issues, getting started), rather than the library sniffing the runtime;
  `tests/runtime/http.test.js` pins both the replay and that `fetch`.
- **APNs** goes over `node:http2`, which Bun and Deno implement through their Node compatibility, so
  `tests/runtime` sends to a local HTTP/2 server on all three. The replay of Deno's `fetch` above
  would send an SMS twice from a provider without an idempotency key, so the providers of the
  channels are tested for it on Deno as the email ones are. Bun's `node:http2` (1.4.3) closes a
  stream the server refused (`REFUSED_STREAM`) with no `rstCode`, so a push APNs refused is of
  unknown delivery there rather than unsent, and sends a `TE` other than `trailers`, which
  `internal/http2.js` refuses itself; Deno's `getPrivateKey()` of ECDH writes every scalar in 32
  bytes, where Node drops its leading zeros.
- **Not to repeat** (read in the code of other libraries in October 2026, not reproduced): options
  accepted but never read (Upyo `validateSsl`, which came with the port and is fixed); message POSTs
  retried without an idempotency key (Telnyx unless one is passed, node-telegram-bot-api after a
  timeout, grammY's auto-retry without a limit); HTTP retries stacked at three levels, ignoring
  `Retry-After`, and one circuit breaker and rate limiter for every channel
  (@visulima/notification); and an import that overwrites the global agents of axios (Plivo).
