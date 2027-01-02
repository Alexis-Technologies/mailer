# mailer

[![npm](https://img.shields.io/npm/v/%40alexify%2Fmailer)](https://www.npmjs.com/package/@alexify/mailer)
[![CI](https://github.com/Alexis-Technologies/mailer/actions/workflows/ci.yml/badge.svg)](https://github.com/Alexis-Technologies/mailer/actions/workflows/ci.yml)
[![node](https://img.shields.io/node/v/%40alexify%2Fmailer)](#installation)
[![dependencies](https://img.shields.io/badge/runtime_dependencies-0-brightgreen)](#why-alexifymailer)
[![docs](https://img.shields.io/badge/docs-online-blue)](https://mailerat.vercel.app/)
[![license](https://img.shields.io/npm/l/%40alexify%2Fmailer)](./LICENSE)

**Email, SMS, chat and push for Node.js, with a reliability layer.** Its own SMTP client, MIME
builder, DKIM signing and eighteen HTTP email providers, nineteen providers of the other channels,
and on top of them what the other libraries leave to the application: a persistent queue, on BullMQ
or a transactional outbox in MongoDB, whose workers render templates of the engine you use and know
a permanent failure from a temporary one, an audit of every state of a message, one model of
delivery events and idempotency; next suppression. Zero runtime dependencies.

> **Status: 2.0 is email, SMS, RCS, chat apps and push on one reliability layer.** 1.0 ported
> the transport from [upyo](https://github.com/dahlia/upyo) 0.7.0; 1.1 adds what
> [nodemailer](https://github.com/nodemailer/nodemailer),
> [unemail](https://github.com/productdevbook/unemail) and
> [sently](https://github.com/omqkhafi/sently) did better: sendmail, ten more HTTP providers,
> attachments from paths and URLs, one-click List-Unsubscribe, verified webhooks into one model of
> delivery events, and decorators for circuit breaking, rate limits, idempotency, hooks and
> mirroring; 1.2 adds the queue (`./queue`, with a BullMQ driver in `./bullmq` and a
> transactional outbox in `./mongodb`), templates by name over nine engines (`./templates`) and
> the audit of the states of a message (`./audit`); 2.0 adds the [other channels](#channels).
> Upgrading from 1.x changes some names and import paths, which the
> [changelog](https://github.com/Alexis-Technologies/mailer/blob/main/CHANGELOG.md) lists.
> Suppression is next.

### 📖 [Read the documentation →](https://mailerat.vercel.app/)

## Why @alexify/mailer

- **Its own transport.** An SMTP client (pool, STARTTLS, PIPELINING, DSN, SMTPUTF8, OAuth 2.0, an
  HTTP CONNECT proxy or any socket you connect), sendmail, a MIME builder (IDN domains as
  punycode, 7bit, quoted-printable or base64 by content) and DKIM (RSA-SHA256, Ed25519), JMAP, and
  eighteen HTTP providers on `fetch`: Amazon SES v2, Resend, SendGrid, Mailgun, Postmark, Brevo,
  Mailjet, MailerSend, SparkPost, Mailtrap, Maileroo, Lettermint, ZeptoMail, SMTP2GO, Azure
  Communication Services, Scaleway, Cloudflare and Plunk. Secure by default: TLS certificates are
  verified, AUTH never goes over plain text, CRLF in a header is rejected, and no file or URL is
  read for an attachment unless you ask.
- **What happens after `send()`.** The webhooks of fifteen providers, each verified before it is
  read and taken as handled only once your handler commits it, give one model of delivery events
  (delivered, bounced, complained, …). A queue on BullMQ or a store of yours sends each message
  once per key, retries what may pass and fails what will not, and an audit sink hears every state
  from `queued` to `bounced`; in MongoDB, the job is written in the transaction of its cause.
  Next: suppression. None of the
  [fourteen libraries compared](https://mailerat.vercel.app/guide/comparison) has them.
- **Sent once, or known to be unknown.** Errors are classified as permanent or temporary, and a
  failure after which the provider may have taken the message is marked `deliveryUnknown`:
  `./retry` and `./pool` never send it again. `./idempotency` reserves a key before the send,
  `./breaker` lets one probe through a failing provider, and `./ratelimit` keeps to its quota.
- **Correct before broad.** The tests read the composed messages back with an independent parser
  and check DKIM with an independent verifier, and the suites run on Node 22, 24 and 26, Bun and
  Deno; golden `.eml` messages and fuzzing of headers, `multipart/related`, dot-stuffing and
  internationalized addresses are planned.
- **Zero dependencies.** Built on `node:*` modules and `fetch`. What a part needs from your
  application is passed in: the OpenTelemetry providers, a pino-like logger, BullMQ's classes,
  your template engine (EJS, Handlebars, Pug, MJML, Liquid, Nunjucks, Eta, Mustache, React Email)
  and the collections of MongoDB. CommonJS with ESM named imports and hand-written TypeScript
  typings, no build step. The requests of the providers, the runs of the queue and the webhooks
  are published on `node:diagnostics_channel` (`DIAGNOSTICS_CHANNELS`) for your instrumentation.

## Channels

2.0 adds the channels that are not email, each provider through its own HTTP API rather than its
SDK, on the reliability layer above: SMS (Twilio, Vonage, Infobip, Sinch, AWS End User Messaging,
and TurboSMS, AlphaSMS and SMSClub for Ukraine), RCS (Google RBM), WhatsApp, Messenger and
Instagram (Meta's APIs), Telegram, Viber, Slack, Discord, Microsoft Teams, Google Chat, and push
(FCM, APNs, Web Push). A channel message is checked before it is sent (an E.164 number, the
segments of an SMS, the WhatsApp template outside the 24-hour window, text escaped for the
channel's markup, mentions of everyone off unless allowed), goes through the same queue, audit,
idempotency and decorators as an email, and fails in classes of its own (an opt-out, a blocked
bot, an unregistered push token: never retried). 2.1 will close the loop: the verified webhooks of
the channels, one suppression list for email and the channels, and a fallback from WhatsApp to
SMS to email on the outcome of a message. The messages of the channels and their checks are in
`@alexify/mailer/channels`
([messages of the channels](https://mailerat.vercel.app/channels/messages)), and the nineteen
providers are a subpath each (`@alexify/mailer/twilio`, `@alexify/mailer/telegram`…). Each was run
on a real account before its release, but Sinch, AlphaSMS, SMS Club, Google RBM, the bots of Viber
and RCS through Twilio, which are untested live.

## Installation

```bash
pnpm add @alexify/mailer
# or
npm install @alexify/mailer
```

Requires Node.js 22 or newer. Bun and Deno run it too, tested in CI; on Deno, see
[Bun and Deno](https://mailerat.vercel.app/guide/getting-started#bun-and-deno) for the
permissions and the `fetch` to pass.

## Usage

The root entry builds messages; each transport is a subpath of the same package:

```js
const { createMessage } = require('@alexify/mailer');
const { SmtpTransport } = require('@alexify/mailer/smtp');

const transport = new SmtpTransport({
  host: 'smtp.example.com',
  port: 587,
  auth: { user: 'user@example.com', pass: 'secret' },
});

const receipt = await transport.send(
  createMessage({
    from: 'Alex <alex@example.com>',
    to: 'bob@example.net',
    subject: 'Hello',
    content: { text: 'Hi there.', html: '<p>Hi there.</p>' },
  }),
);
if (!receipt.successful) console.error(receipt.errorMessages);
```

| Subpath | What it is |
| --- | --- |
| `@alexify/mailer` | messages, attachments, calendar parts, the `Transport` contract, receipts, delivery events |
| `/mime` | MIME composition and DKIM signing |
| `/attachments`, `/render` | attachments from a path, a URL, a data URI or a stream; the content of a renderer, React Email |
| `/templates` | templates by name over EJS, Handlebars, Pug, MJML, Liquid, Nunjucks, Eta, Mustache or React Email: locales, layouts, subjects, CSS inlined |
| `/queue`, `/bullmq`, `/mongodb`, `/audit` | the queue and its worker, the BullMQ driver, the MongoDB outbox (and its audit and idempotency stores), the states of a message and their sinks |
| `/smtp`, `/sendmail`, `/jmap` | SMTP, sendmail and JMAP transports |
| `/ses`, `/resend`, `/sendgrid`, `/mailgun`, `/postmark`, `/brevo`, `/mailjet`, `/mailersend`, `/sparkpost`, `/mailtrap`, `/maileroo`, `/lettermint`, `/zeptomail`, `/smtp2go`, `/azure`, `/scaleway`, `/cloudflare`, `/plunk` | HTTP providers |
| `/webhooks`, `/webhooks/<provider>` | verified webhooks of fifteen providers, an entry each, read into delivery events |
| `/pool`, `/retry`, `/breaker`, `/ratelimit`, `/idempotency`, `/hooks`, `/tee`, `/otel`, `/logger` | decorators: failover, retries, circuit breaking, rate limits, idempotency, hooks, mirroring, OpenTelemetry, logging |
| `/mock` | an in-memory transport for tests |

Every transport takes `generateId` for the identifiers it makes (a ULID or a cuid2 instead of a
UUID) and a pino-like `logger` for what happens inside it, and every HTTP transport a `fetch`,
such as one bound to an undici `Agent` or a proxy; see
[your own fetch and identifiers](https://mailerat.vercel.app/guide/getting-started#your-own-fetch-and-identifiers).

Through a queue, the worker renders the template and sends the message, and the queue retries
what may pass:

```js
const { Queue, Worker } = require('bullmq');
const ejs = require('ejs');
const { createQueue } = require('@alexify/mailer/queue');
const { createBullMQDriver } = require('@alexify/mailer/bullmq');
const { createEjsEngine, createFileLoader, createTemplateRenderer } = require('@alexify/mailer/templates');

const queue = createQueue({
  driver: createBullMQDriver({ bullmq: { Queue, Worker }, connection: { host: 'localhost' } }),
  // Whoever can write to Redis cannot make the worker send a message of theirs.
  signingKeys: [{ id: '2026-10', secret: process.env.MAIL_JOB_KEY }],
});
await queue.enqueue({
  kind: 'template',
  template: 'reset-password', // emails/reset-password.ejs, its subject in its front matter
  context: { url },
  from: 'no-reply@example.com',
  to: user.email,
  idempotencyKey: `reset-password:${resetRequest.id}`, // an id, never an address or a token
});

queue.createWorker({
  transport,
  renderer: createTemplateRenderer({
    engine: createEjsEngine({ ejs }),
    loader: createFileLoader({ dir: 'emails' }),
  }),
});
```

A job holds its message only until it is done with (`retainData`), and may be sealed by a codec
of yours; a job that kills its worker is given up rather than sent round for ever; tenants can
take turns (`fairness: 'tenant'` on the outbox), and `instrumentHandler` of `/otel` gives the
worker its spans and metrics. See the [queue guide](https://mailerat.vercel.app/guide/queue).

The same names import from ESM (`import { SmtpTransport } from '@alexify/mailer/smtp'`). The
[API reference](https://mailerat.vercel.app/api/exports) lists every member, and the
[guide](https://mailerat.vercel.app/guide/getting-started) every transport.

## Compared with alternatives

The [comparison](https://mailerat.vercel.app/guide/comparison) puts Nodemailer, emailjs, Upyo,
unemail, sently, worker-mailer, edge-mailer, MIMEText and the SDKs of Resend, SendGrid, Mailgun,
Postmark, Mailtrap and Amazon SES side by side, feature by feature, from their source code. The
[comparison for the channels](https://mailerat.vercel.app/guide/comparison-channels) does the
same for eleven libraries of SMS, chat apps and push (@visulima/notification,
@thinwrap/notifications, Novu, notifme-sdk, the SDKs of Twilio, Telnyx, Vonage, Plivo and Sinch,
grammY and node-telegram-bot-api), from their published packages.

## Credits

The transport layer is a port of [upyo](https://github.com/dahlia/upyo) 0.7.0 by Hong Minhee
(MIT), converted to CommonJS with hand-written types and no dependencies. Features of 1.1 are
ported from [nodemailer](https://github.com/nodemailer/nodemailer) 10.0.16 by Andris Reinman
(MIT-0), [unemail](https://github.com/productdevbook/unemail) 0.7.0 (MIT) and
[sently](https://github.com/omqkhafi/sently) 1.2.2 (MIT), with their known bugs fixed in the port.
The channels of 2.0 take features from
[@thinwrap/notifications](https://github.com/thinwrap/notifications-ts),
[node-telegram-bot-api](https://github.com/yagop/node-telegram-bot-api),
[http_ece](https://github.com/web-push-libs/encrypted-content-encoding),
[message-segment-calculator](https://github.com/TwilioDevEd/message-segment-calculator),
[split-sms](https://github.com/Codesleuth/split-sms) and
[@parse/node-apn](https://github.com/parse-community/node-apn) (all MIT), fixing their known bugs
in the port. The notices of them all are in
[THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).
[@visulima/notification](https://github.com/visulima/visulima),
[twilio-node](https://github.com/twilio/twilio-node), the
[Slack SDKs](https://github.com/slackapi) and
[botframework-connector](https://github.com/microsoft/botbuilder-js) were read for what they get
wrong, and none of their code is here.

## Changelog

See [CHANGELOG.md](./CHANGELOG.md).

## License

[MIT](./LICENSE) © Alexis Technologies
