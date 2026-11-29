# Diagnostics channels

The package publishes what it does on channels of
[`node:diagnostics_channel`](https://nodejs.org/api/diagnostics_channel.html), beside
the `logger` its components take, for the instrumentation of an application to
subscribe to. It depends on no SDK: a channel without subscribers costs one
check, and a message is built only while one has subscribers. No message holds a
recipient, the content of a message, the path of a URL (the token of a Telegram
bot is in its path) or a secret.

```js
const diagnostics = require('node:diagnostics_channel');
const { DIAGNOSTICS_CHANNELS } = require('@alexify/mailer');

diagnostics.subscribe(DIAGNOSTICS_CHANNELS.httpRequest, (message) => {
  requestDuration.record(message.durationMs / 1000, {
    provider: message.provider,
    outcome: message.outcome,
  });
});
```

| Channel | Published | Message |
| --- | --- | --- |
| `alexify:mailer:http.request` (`httpRequest`) | each attempt of a request of an HTTP provider, retries included | `provider` (the id of the transport), `method`, `host`, `attempt` (from 1), `statusCode` of an answer, `outcome` (`answered`, `timeout`, `failed`), `durationMs` |
| `alexify:mailer:queue.job` (`queueJob`) | each run of a job by `createJobHandler` of `./queue` | `jobId`, `name` (`mail`, or the channel), `attempt`, `outcome` (`ack`, `retry`, `fail`, `release`), `code` of a retry or a failure, `durationMs` |
| `alexify:mailer:webhook` (`webhook`) | each request a webhook verifier takes or refuses | `provider`, `status` (`taken`, `refused`, `error`), `reason` of a refusal, `events`, `durationMs`: what `onVerify` hears |

A subscriber runs inside the operation that publishes, synchronously. One that
throws does not fail it: Node.js rethrows the error on a later tick, as for any
channel, where it reaches `uncaughtException`, so a subscriber guards its own
work. SMTP, sendmail and JMAP publish nothing yet; their `logger` tells what they
do.

The types of the messages are `HttpRequestDiagnostic`, `QueueJobDiagnostic` and
`WebhookDiagnostic` of the root entry.
