# src/CLAUDE.md — The code of the package

What spans the subpaths: the modules and their types, the contract every transport keeps, the
ports, the conventions of `src/`. What one folder alone is about is in the `CLAUDE.md` of that
folder; what holds for the whole repository is in [CLAUDE.md](../CLAUDE.md).

## No build step: CommonJS + hand-written types

- `src/` is plain CommonJS (`require`/`module.exports`) and ships as is. No TypeScript syntax, no
  `import`/`export`, no `'use strict'`.
- The root `index.js` is a one-line shim over `src/index.js`.
- `src/index.js` lists every export **by name** (`module.exports = { createMessage, … }`), never by
  spreading module objects. cjs-module-lexer only sees named keys, and ESM
  `import { createMessage } from '@alexify/mailer'` depends on it.
- `index.d.ts` is the only source of the public types, written by hand. A public API change touches
  `src/index.js`, `index.d.ts` and a test together. `tests/unit/export-parity.test.js` compares
  runtime exports with the declared value exports and imports every name from ESM.
  `tests/types/index.test-d.ts` (tsd) pins signatures. `check:dts` needs `--target es2022` because
  there is no tsconfig.
- `package.json` has a closed `exports` map (`types` first, then `default`), `sideEffects: false`,
  `"type": "commonjs"` (Node's default, declared for Deno, which otherwise reads `.js` as ESM)
  and a `files` allowlist: `index.js`, `index.d.ts`, `src`, README, CHANGELOG, LICENSE,
  THIRD_PARTY_NOTICES.md and SECURITY.
- **Subpaths, not a monorepo.** A subpath is a directory `src/<subpath>/` with an `index.js` that
  lists its exports by name, an `index.d.ts`, and an entry
  `"./<subpath>": { "types": "./src/<subpath>/index.d.ts", "default": "./src/<subpath>/index.js" }`
  in the exports map. The export-parity, bundle and graph tests, `scripts/size.js` and `check:dts`
  (`scripts/check-dts.js`) read the exports map, so a subpath is checked as soon as it is declared.
  A subpath may nest in another: `./webhooks/ses` is `src/webhooks/ses/`, whose modules may require
  those of `src/webhooks/` (the request layer of the webhooks), never the other way, nor a
  sibling's. A subpath's d.ts imports the shared types from `'../../index.js'`.
  `tests/unit/graph.test.js` keeps `src/` free of require cycles and lets a subpath require another
  one only along the edges it lists.

## Zero dependencies: drivers are passed in

There is no `dependencies` or `peerDependencies` key in `package.json`, and there won't be one.

- **The transports are built on `node:*` and `fetch`:** SMTP on `node:net`/`node:tls`, DKIM and
  the SES SigV4 signature on `node:crypto`, HTTP providers on the global `fetch`. No provider SDK.
- **So are the channels (2.0):** the SMS and RCS APIs, Meta's Graph API, the bot APIs of Telegram
  and Viber, Slack's Web API, Discord's REST API, the webhooks of Teams and Google Chat, FCM and
  Web Push are HTTPS with JSON or form bodies over `fetch`. **APNs is the exception:** it
  requires HTTP/2, which Node's `fetch` does not speak, so it goes over `node:http2`. The JWTs of
  FCM (RS256, a service account) and APNs (ES256), the signatures of webhooks (HMAC, Ed25519) and
  the encryption and VAPID of Web Push (RFC 8291, RFC 8292) are `node:crypto`. The SDKs of the
  providers bring axios, `request`, `firebase-admin` and a dozen packages each.
- **Infrastructure drivers are injected.** An adapter for a queue or a store takes the client or
  module the application created (a BullMQ `Queue`, a `MongoClient` or `require('mongodb')`), the
  way `./mongodb` of `@alexify/metaschema` takes the driver module. The package never `require`s
  them; they are devDependencies only, for tests.
- `tests/unit/dependencies.test.js` fails if `package.json` gains a dependency key or anything
  under `src/` requires a module that is neither a `node:` builtin nor a relative `.js` file.
- If a small helper is needed, copy it into `src/` with an attribution header rather than adding a
  dependency.

## The contract of the root entry

The root entry is the contract every subpath shares, ported from `@upyo/core` (`src/core/`):

- **`Message`**, built by `createMessage()`, which parses and validates the addresses (CR and LF
  are rejected), the attachments, the Message-ID and the threading headers, the date and an
  iCalendar part. `Address`, `Attachment` (bytes, a `Promise`, a `Blob` or a factory of chunks)
  and `Priority` go with it.
- **`Transport<TProviderId>`**: `send(message, { signal }) → Receipt` and
  `sendMany(messages) → AsyncIterable<Receipt>`. `RawTransport` adds `sendRaw()` for a ready MIME
  message (`RawMessage`, checked by `createRawMessagePlan`), `VerifiableTransport` adds
  `verify()`.
- **`Receipt`**: `{ successful: true, messageId }` or
  `{ successful: false, errorMessages, errors, retryable }`. A `ReceiptError` carries a `category`
  (auth, rate-limit, network, timeout, validation, rejected, unsupported, server-error,
  service-unavailable, configuration, unknown), `retryable`, `statusCode` and
  `retryAfterMilliseconds`; `classifyHttpStatus` and `classifyReceiptError` classify. A transport
  reports a failure in a receipt rather than by throwing.

The contracts of the reliability layer are types of the root with no code: a job and its drivers in
[queue/CLAUDE.md](queue/CLAUDE.md), the states of a message and the audit sink in
[audit/CLAUDE.md](audit/CLAUDE.md), `DeliveryEvent` in [webhooks/CLAUDE.md](webhooks/CLAUDE.md),
`ChannelMessage` in [internal/channel/CLAUDE.md](internal/channel/CLAUDE.md). For the channels the
contract of a transport gains:

- **`Transport<TProviderId, TMessage extends AnyMessage = Message>`**, `VerifiableTransport`
  likewise; `RawTransport` stays email's. `./router` sends each message through the transport of
  its channel. A receipt gains `channel?`, `segments?` and `state?: 'accepted' | 'sent'` (a
  channel that reports no delivery, such as a work chat or push, stops at `sent`).
- **The categories of the channels:** `invalid-recipient`, `opted-out`, `outside-window` (the 24
  hours of Meta), `blocked` (the user blocked the bot), `not-on-channel` (a reason to fall back),
  `unregistered` (a push token or a subscription gone: drop it), none retried, and `unreachable`
  (the handset, for now), retried; `retryable` defaults from the category (`CHANNEL_RETRYABLE`
  of `core/receipt.js`), and no word of an error leads to them. `./pool` stops its failover
  at each of them but `unreachable`, which another route may reach (`STOP_FAILOVER`), and its
  transports are of one channel (a pool of several is a type error; `./router` sends them).

**What 2.0 keeps byte for byte** is pinned by `tests/unit/golden.test.js` on values of 1.2.1:
the fingerprint of a message (which reads neither `channel` nor `tenantId`), the JSON, hash,
HMAC, id, Message-ID and Content-IDs of an email job, the envelope of a sealed one, the ids of
audit events, the ranks of 1.2 and the keys of `./idempotency`; and by the jobs 1.2.1 wrote in
`tests/fixtures/queue/`, which are never written again. A test there that fails is a break.

## Providers

- **Thirty-seven providers, then few new ones.** The eight HTTP providers of upyo came with the
  port; 1.1 adds the ten most used of unemail and sently (Postmark, Brevo, Mailjet, MailerSend,
  SparkPost, ZeptoMail, SMTP2GO, Azure Communication Services, Scaleway and Cloudflare); 2.0 adds
  the nineteen of the channels, few per channel. Each provider adds its webhooks and API drift to
  maintain, so another one waits for a user who needs it, and none is released before a live run
  of its e2e suite, but for a route the maintainer exempts (see "Release process" in
  [CLAUDE.md](../CLAUDE.md)).
- **A subpath per vendor, not per channel:** `./twilio` holds SMS, MMS, WhatsApp and RCS, `./meta`
  WhatsApp, Messenger and Instagram; AWS goes by service (`./aws-sms`, as `./ses`).
- **HTTP APIs, not SDKs; official APIs only.** WhatsApp through the Cloud API or a BSP, never
  through clients that drive WhatsApp Web (Baileys, whatsapp-web.js), which break its terms and
  get numbers banned; Signal (bots only through the unofficial signal-cli) and iMessage (only
  through Apple's certified providers) are out for the same reason.

## Code ported from upyo

Most of the transport layer is a port of [upyo](https://github.com/dahlia/upyo) 0.7.0 (MIT,
Copyright 2025 Hong Minhee; the notice is in `THIRD_PARTY_NOTICES.md`): one subpath per upyo
package, with `@upyo/core` at the root, `@upyo/opentelemetry` as `./otel`, and `@upyo/logtape`
replaced by `./logger`, which takes any pino-like logger.

- Every ported file, source or test, starts with the attribution header:
  ```js
  // Ported from upyo v0.7.0 (packages/smtp/src/smtp-connection.ts)
  // https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee
  ```
  A d.ts names the directory of its package
  (`// Types ported from upyo v0.7.0 (packages/smtp/src)`), as its types come from several files,
  and lines that say how a file was adapted may come between the two. A file that is not a port
  starts with `// Not ported:` and what it is. `tests/unit/attribution.test.js` checks one or the
  other in every file the package ships.
- **The port keeps upstream's behavior.** What changes is the platform: CommonJS and the code style
  below, `node:crypto` instead of `@noble/hashes`, the OpenTelemetry providers and the logger passed
  in, fallbacks for runtimes older than Node 22 dropped, the `@since` tags of upyo versions removed,
  and, from 2.0, the positional arguments of its error classes moved into their `options` (see
  "Conventions" below). A known upstream bug is fixed afterwards in its own `fix:` commit with a
  test that fails without it, not during the port.

- A lint rule that upstream code breaks is suppressed on the line,
  `// oxlint-disable-next-line <rule> -- upstream`, rather than rewritten; lifting those is a later
  refactor, like TS `private` fields, which stay plain properties (the tests reach into them).
  Style-only rules (`curly`, `object-shorthand`) are fixed instead, and a property access split over
  lines in a test goes through a variable (`no-unexpected-multiline`).

The known bugs of upstream (1–14) and those found and fixed after the port (15–89) are in
[`BUGS.md`](../BUGS.md), "Code ported from upyo"; a new one adds its entry there.

**The transport is ported from upyo, not a wrapper over Nodemailer.** The comparison advises against
rewriting SMTP (Nodemailer has 15 years of edge cases). Upyo already has the transport the roadmap
planned, on the same platform (zero dependencies, `node:net`, `fetch`), so it is ported file by file
instead of written anew; its known bugs are fixed afterwards, and the correctness suite of Phase 1
still applies to it.

## Code ported from nodemailer, unemail and sently

From 1.1 the package also takes the features of three libraries of `docs/comparison.json` where
they lead it: [nodemailer](https://github.com/nodemailer/nodemailer) 10.0.16 (MIT-0, Copyright
2011-2023 Andris Reinman), [unemail](https://github.com/productdevbook/unemail) 0.7.0 (MIT,
Copyright 2025 Wind) and [sently](https://github.com/omqkhafi/sently) 1.2.2 (MIT, Copyright 2026
sendx contributors). Their notices are in `THIRD_PARTY_NOTICES.md`.

- **What is ported is the feature, onto the contracts of this package:** the mapping of a
  provider's fields, an algorithm (a token bucket, a circuit breaker), the formatting of header
  fields, and the test cases. The code lands on `Receipt`, `src/internal/http.js` and the injected
  options; the HTTP paths, retries and error models of the sources are not kept.
- **Known upstream bugs are fixed in the port,** unlike upyo's: in the same `feat:` commit, each
  with a test that fails on upstream's behavior and an entry in `BUGS.md` (N for nodemailer,
  U for unemail, S for sently). A ported test that pinned upstream's behavior says "Changed in the
  port".
- A ported file starts with the header of its source, as for upyo:
  ```js
  // Ported from nodemailer v10.0.16 (src/sendmail-transport/index.ts)
  // https://github.com/nodemailer/nodemailer — MIT-0, Copyright 2011-2023 Andris Reinman
  ```
  The notice of unemail is `// https://github.com/productdevbook/unemail — MIT, Copyright 2025
  Wind`, that of sently `// https://github.com/omqkhafi/sently — MIT, Copyright 2026 sendx
  contributors`. A file with a second source names it further down, `// Also ported from <name>
  v<version> (<path>)` followed by its notice. Ported test suites keep their `describe` and the
  wording of their `it` titles after `should`, as upyo's do; the `expect` of vitest and bun:test
  becomes `node:assert/strict`.
- **Not ported, on purpose:** the DKIM, SES over the AWS SDK, `addressparser`, `fetch`, `punycode`
  and plugin pipeline of nodemailer (this package does each better or has it); the SMTP client,
  MIME builder, DKIM, fallback, round-robin and retry of unemail (`./smtp`, `./mime`, `./pool` and
  `./retry` are safer); the `{{var}}` engine, SMS, WhatsApp and push, socket adapters, pool, retry,
  fallback, rate limiter and idempotency of sently (unemail's are the base where one is needed).

The bugs of the sources fixed in the port (N, U, S) and those of 1.1 found in review before
its release (R) are in [`BUGS.md`](../BUGS.md), "Code ported from nodemailer, unemail and
sently".

## Code ported for the channels

From 2.0 the package takes the features of the libraries of the channels where they lead, as 1.1
took nodemailer's, unemail's and sently's; none is a base to port file by file (§3 of
`PLAN-channels.md`, which says what each source gives and where it goes). The six MIT sources whose
code is ported have their notices in `THIRD_PARTY_NOTICES.md` and their entries in `SOURCES` of
`tests/unit/attribution.test.js`: @thinwrap/notifications 1.2.0, node-telegram-bot-api 2.1.0,
http_ece 1.2.1, message-segment-calculator 1.3.0, split-sms 0.1.7 and @parse/node-apn 8.1.1;
@visulima/notification, twilio-node, @slack/bolt, @slack/web-api and botframework-connector, whose
bugs were read but whose code no shipped file takes, left them before 2.0, and `attribution.test.js`
fails on a source no shipped file names. Their clones, read-only, are in
`~/Documents/open-source/messenger-alternatives/`, whose README indexes them.

- **What is ported is the feature, onto the contracts of this package** (`Receipt`,
  `createApiClient`, the injected `fetch`, the `signal`), not the HTTP layer, the retries or the
  error model of the source. Pure functions and tables may come nearly as written (the error
  tables of thinwrap, the signature of twilio-node, the record of http_ece, the GSM-7 table of
  message-segment-calculator).
- **A known bug of the source is fixed in the port,** in the same `feat:` commit, with a test
  that fails on the source's behavior and an entry in `BUGS.md`, under a prefix apart from
  N, U, S and R: V visulima, T thinwrap, NV Novu, TG node-telegram-bot-api and grammY, TW
  twilio-node, VG Vonage, SN Sinch, AP node-apn, FB firebase-admin, DC discord.js, SL the Slack
  SDKs, VB viber-bot, BB botbuilder, EC http_ece. §8 of the plan lists the bugs found so far. A
  ported test that pinned the source's behavior says "Changed in the port".
- A ported file starts with the header of its source, as for upyo, its path relative to the root
  of the package (in a monorepo, the package's directory):
  ```js
  // Ported from @thinwrap/notifications v1.2.0 (src/providers/twilio/twilio.connector.ts)
  // https://github.com/thinwrap/notifications-ts — MIT, Copyright 2026 Dmitry Polyanovsky & contributors
  ```
  A second source is `// Also ported from <name> v<version> (<path>)` with its notice. A source in
  JavaScript names a file of its own layout (`lib/client.js` of node-apn, `ece.js` of http_ece).
- **The Apache-2.0 sources** (the SDKs of Vonage and Sinch, viber-bot, firebase-admin,
  discord.js) are written from the providers' documentation, their algorithms being a few lines
  each, so that the package stays MIT; their test vectors live in `tests/`, which is not
  published, with a line of attribution in the test file. `web-push` (MPL-2.0) and the WhatsApp
  Node SDK (Facebook Platform License) are not copied at all.
- A source that no shipped file names when 2.0 is released leaves `THIRD_PARTY_NOTICES.md` and
  `SOURCES`.

The bugs of the sources fixed in the port (T, V, NV, TG, TW, VG, SN, AP, FB, DC, SL, VB, BB,
EC) and those of 2.0 found in review before its release (C) are in [`BUGS.md`](../BUGS.md),
"Code ported for the channels"; a new one adds its entry there.

The suites ported with the code are held in [tests/CLAUDE.md](../tests/CLAUDE.md), "Ported
suites".

## Conventions

The style is `js-conventions` of alexiskills with the rules of
[CLAUDE.md](../CLAUDE.md), "Conventions". In `src/` the lint also forbids every array iteration
method (`map`, `filter`, `some`, `every`, `find`, `findIndex`, `findLast`, `findLastIndex`,
`reduce`, `reduceRight`, `flatMap`, `forEach`) through `no-restricted-properties`, with the unicorn
rules `no-array-for-each`, `no-array-reduce`, `no-useless-spread` and `prefer-set-has`, and warns of
a function past 80 lines (`max-lines-per-function`); tests under `src/` would be exempt, and there
are none. What mailer adds to the rules of the skill:

- **no JSDoc in `src/`,** ported files included: the public API is documented in the `.d.ts`,
  and a comment of `src/` is a `//` line that says why (a gotcha, a protocol, a bug it keeps
  from coming back), never a label that restates the next line, a `@param` or an example
  (moved there on 2026-11-27, 1233 blocks);
- **observers never fail what they watch:** a logger, a listener (`onMirror`, `onVerify`,
  `onStateChange`, `onRetry`), an instrument of `./otel` and a subscriber's application code
  run through `callListener` of `src/internal/callback.js` or a guard of their own, which tells
  a throw and the rejection of a returned promise and goes on; a step that must block (an
  audit sink under `auditStrict`) is a step, not an observer;
- **every wait has a deadline,** the caller's signal or a timeout of the component: a slot of
  a pool, a place of `./sendmail`, a store passed in, a lookup;
- **one pass, keyed collections:** whatever a collection gives is computed in one pass with an
  early exit, and no array is made only to be iterated (a spread iterable, `Array.from(string)`,
  `split` only to test); membership goes through a module-level `Set`, keyed lookups through a
  `Map` built once, and caches or metadata on objects the library does not own (a `Message`, a
  config, a transport) through a `WeakMap` or `WeakSet` rather than a property on them; plain
  objects stay for fixed shapes;
- **`Object.create(null)`** for dictionaries and for tables keyed by the caller's or a peer's
  input (headers, metadata, the fields of a provider's JSON);
- **one loop over an object, `Object.keys` and an index loop**, a peer's JSON and a literal
  included, where alexiskills 1.1.2 would let `for…in` walk those two: `src/` holds no
  `for…in`, so a reader never asks whether an object is of known origin;
- **logging:** a component tells what happens to the pino-like `logger` it is given
  (`createLog` of `src/internal/log.js`), and never logs on its own. Without one it prints
  only what the application must hear: a degradation of mail (`warnDegradation`,
  `console.warn`), and the failure of a function of the application or of a token, as a
  process warning of a few a minute (`warnProcess` and `warnThrown` of
  `src/internal/callback.js`), which go to the logger at `warn` when there is one. Every
  entry that can print takes `logger: false`, which silences those too. The one print left
  is a logger that throws (`MAILER_LOGGER_FAILED`, and `./logger`'s own), told once as a
  process warning: it is the logger the application gave;
- **a transport reports a failure in its `Receipt`** (`{ successful: false, errors }`) rather than
  throwing (see "The contract of the root entry"): this is the one place mailer returns an error
  value, which `error-handling` otherwise leaves to hot system code, because a send's outcome is
  data the caller routes (a retry, a failover, the audit, the queue's outcome) and a store persists.
  A transport throws only for input it refuses;
- **errors of refused input** are `MailerTypeError` and `MailerRangeError` of `src/core/errors.js`
  (the root exports them), with a code of the six `ALX_ERR_*` of `ErrorCode` (`index.d.ts`):
  `INVALID_CONFIG` for an option, `INVALID_ARGUMENT` for another argument, `INVALID_MESSAGE` for a
  message or a field of one, `UNSUPPORTED` for what a transport cannot express, `LIMIT_EXCEEDED` and
  `NOT_ALLOWED`. A class keeps the built-in of the plain error it replaced (`TypeError` →
  `MailerTypeError`, `RangeError` → `MailerRangeError`), so that `instanceof` holds; the text of the
  message is not part of the contract, the code is. A throw writes its code, though
  `INVALID_ARGUMENT` is the default:
  `new MailerTypeError(message, { code: 'ALX_ERR_INVALID_CONFIG', cause })`. A new code goes into
  the union, the table of `docs/guide/errors.md` and the source together
  (`tests/unit/error-codes.test.js`), and a test asserts every code a subpath throws.
  `InvalidMessageError` and `RefusalError` of `src/internal/` are subclasses that tell a converter's
  refusal from another throw;
- **every error class takes `(message, options = {})`,** as `error-handling` of alexiskills
  1.2.0 asks: its fields and the `cause` are in `options`, passed to `super` whole, so a cause
  is set only when given, and a call never passes `cause: undefined`. A subclass sets what is
  fixed in the options it passes on (the code of `RefusalError`, the provider of
  `SendGridApiError`); a message the constructor used to write is the caller's, written by a
  helper where several throw it (`notFoundError`, `renderError` and `loadError` of
  `./templates`, `leaseLost` of the polling driver); a class with a message of its own takes
  it as the default of `message`. A field is named as the option that sets it
  (`receiptCode` of `ProviderApiError`, as `code` is the error's), an HTTP status is
  `statusCode` (`WebhookVerificationError`), and the `code` of an SMTP reply stays its number,
  a code of the wire. A class with fields declares the type of its options
  (`QueueErrorOptions`…), the others `ErrorOptions`.

Where mailer keeps a way of its own, on purpose:

- `String(value)` stays where the value may be a symbol: an invalid option or field the caller
  passed, printed in the message of its error, and a value that was thrown, printed in a
  receipt or a warning. A value known to be a string, a number or a peer's JSON is in a
  template literal;
- `let` that holds what the application's code returned (a hook, a callback, a store) starts as
  `undefined`, the value of no return, and so does one whose absence a later reader tells from
  `null` (a field `createEvent` drops when it is `undefined`);
- a hole of an array the caller passes (recipients, attachments, buttons, media, mirrors,
  transports, signing keys) reads as `undefined` and is refused by the check of its item, as
  on 1.x: the loops of `src/` replaced no array method in 2.0 (they were loops before it), so
  the skip of holes alexiskills 1.1.2 asks of such a loop changed nothing here (checked against
  `feature/messenger` on 2026-11-25, sparse arrays of each option giving the same result);
- the waiting lists of `src/internal/gate.js`, `./ratelimit` and `./sendmail` are arrays read
  with `shift()`: the application's own calls grow them, bounded by its concurrency, never a
  peer;
- timers with an `AbortController`, not `AbortSignal.timeout`, where a deadline restarts on
  each step of progress (the DATA of SMTP, a raw upload of JMAP, which `AbortSignal.timeout`
  cannot restart) or where the code must tell its own deadline from the caller's abort (an
  attempt of `src/internal/http.js` by `isExpired`, the timeout of `./pool` by
  `abortedByCaller`): each runs through `timerMs`, so 0 and `Infinity` mean none;
- three request layers of upstream (`mailtrap`, `lettermint`, `maileroo` `http-client.js`) set
  `attempts` on an error they did not make, which the readers of a receipt read along its
  causes; a `WeakMap` would be the rule's form, and is a later refactor;
- **codes that are data keep their format, for good:** the codes of a job's failure and
  outcome (`queue.*`, `render.*`) and of its audit events, which the outbox, BullMQ and an
  audit sink keep, so a new name would split the records of one failure in two; the
  `category` and `code` of a receipt's errors, a classification and the provider's own codes
  (`telegram.bad_request`, `http.429`), which route a retry or a failover rather than being
  thrown; the codes of process warnings and of log records (`MAILER_*`, `queue.lease.lost`),
  which are told, not thrown, as Node's warnings have codes of their own form. `ALX_ERR_` names
  the `code` of an error mailer throws.

## Permissions on Deno

`--allow-net`; `--allow-read` for `fromPath`; `--allow-run` and `--allow-env` for `./sendmail` (its
`child_process` passes the environment on); and `--allow-sys=hostname` for the default EHLO name,
which is `[127.0.0.1]` without it.
