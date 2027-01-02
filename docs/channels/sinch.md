# Sinch

`@alexify/mailer/sinch` sends SMS through the
[Conversation API](https://developers.sinch.com/docs/conversation/channel-support/sms/)
of Sinch, a message to one number each
(`/v1/projects/<projectId>/messages:send`), with an access key of the project.

::: warning Sinch has not been tested live
No message of this transport has gone through a real account: Sinch refused our
sign-up, so there was none to run it on. Its requests, its errors and the token
are written from Sinch's documentation and checked by the unit tests alone. Send
to a phone of your own before you rely on it, read the delivery receipts, and
tell us what you find.
:::

```js
const { SinchTransport } = require('@alexify/mailer/sinch');
const { createChannelMessage } = require('@alexify/mailer/channels');

const sinch = new SinchTransport({
  projectId: process.env.SINCH_PROJECT_ID,
  appId: process.env.SINCH_APP_ID, // an app of the Conversation API with an SMS channel
  keyId: process.env.SINCH_KEY_ID,
  keySecret: process.env.SINCH_KEY_SECRET,
  region: 'eu', // us, eu or br: where the app was made
  from: 'MyBrand',
  callbackUrl: 'https://example.com/webhooks/sinch', // the delivery receipts
});

await sinch.send(
  createChannelMessage({
    channel: 'sms',
    to: '+380671234567',
    text: `Your code is ${code}`,
    priority: 'high',
    expiresAt: new Date(Date.now() + 10 * 60_000),
    metadata: { correlationId: login.id },
  }),
);
// { successful: true, messageId: '01F…', provider: 'sinch', channel: 'sms',
//   state: 'accepted', segments: 1 }
```

The access key is exchanged for a token, asked for once, held until it nears its
end and shared by every send. `region` is taken from Sinch's closed list, as it is
written into the host the token goes to, and must be the one the app was made in.

::: tip The older SMS API
The SMS API of a service plan (`servicePlanId`, `apiToken`) reached its end of
sale on 15 April 2026 and is for existing integrations only, so this transport
does not use it. To move an account of it, make an app of the Conversation API
with that service plan as its SMS channel: see Sinch's
[migration guide](https://developers.sinch.com/docs/sms/migration-guide/overview).
:::

## What goes

| Message | Request |
| --- | --- |
| `to` | the `SMS` identity of the recipient, the number without `+` |
| `from`, or none | `channel_properties.SMS_SENDER`, else the transport's, else the default sender of the channel |
| `text` | `message.text_message.text`, 2000 characters at most, the limit of Sinch's SMS API |
| `priority: 'high'` | `queue: 'HIGH_PRIORITY'` |
| `expiresAt` | `ttl`, when it is sooner than the three days Sinch keeps an SMS |
| `metadata.correlationId` | `message_metadata`, which the delivery receipts give back |
| `payload` | the fields of the request over those (`channel_properties` beside the sender, `processing_strategy`), but the app, the recipient and the message |

The transport's `callbackUrl` is the `callback_url` of each message. An SMS goes
by its own channel alone (`channel_priority_order: ['SMS']`), whatever others the
app has. Media and buttons are refused before any request.

## Receipts

Sinch queues a message and tells its delivery to the callback: a receipt says
`state: 'accepted'`, the id of the message its id, and the segments
`countSegments` of [`./channels`](/channels/messages) counts, as Sinch tells none
in its answer. A sender or a number the channel refuses is told by the callback
too.

| Error | Category |
| --- | --- |
| 400 | `validation` |
| 401, an access key refused | `auth` |
| 403 (a key of another project, an account out of credit), 404 (an app of another project or region) | `configuration` |
| 429 | `rate-limit`, retried |
| 500, 501, 502 | of unknown delivery |
| 503, another 5xx | `server-error`, retried |

The API takes no idempotency key: a send whose answer was lost, or was a 500, a
501 or a 502, is never retried, and its receipt is `deliveryUnknown`.

`verify()` reads the app, which checks the key, the project, the app and its
region, and sends nothing.
