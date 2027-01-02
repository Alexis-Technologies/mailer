# src/internal/channel/CLAUDE.md — The messages of the channels

The model of a message that is not an email. `./channels` exports these modules, and the transports
of the channels require them. What a transport of a channel gives back, its categories and the
decisions about its providers are in [src/CLAUDE.md](../../CLAUDE.md).

## Layout

```
channels.js             the names of the channels, which ./router reads alone
message.js              createChannelMessage and its checks
phone.js  calling-codes.js   E.164 from the way people write a number
segments.js  gsm7.js    the segments of an SMS
length.js               the length of a text as the chat apps count it
markup.js  lines.js     text escaped for the markup of a chat, and its line ends in Markdown
recipient.js            the recipient of a message as one string, for the decorators
failure.js              the receipt of a failure of a transport of a channel
webhook-url.js          the URL of a webhook of a work chat, which is its credential
```

## The model

- **`ChannelMessage`**, built by `createChannelMessage()` of `./channels` (its modules in
  `src/internal/channel/`): `channel` (`sms`, `rcs`, `whatsapp`, `messenger`, `instagram`,
  `telegram`, `viber`, `slack`, `discord`, `teams`, `google-chat`, `push`), `to` (E.164 for SMS,
  RCS and WhatsApp, normalized with `defaultCountry`; a scoped id for Messenger, Instagram and
  Viber; a chat id or `@channel` of Telegram; none for the webhook of a work chat; a device token,
  a topic or a Web Push subscription), `from?`, `text`, `media`, `buttons`, a `payload` of the
  channel's own as JSON (Block Kit, an Adaptive Card, an embed, the overrides of a push),
  `mentions` (none unless allowed), `tags`, `priority`, `metadata` (`correlationId` there, as for
  email), `tenantId`, `idempotencyKey`, `scheduledAt`, `expiresAt`; WhatsApp's `template`,
  `thread` of four, and push's `title` and `data`. A field of another channel is refused.
  `Message` has `channel: 'email'` and `tenantId?`; a message without `channel` is email at run
  time. `AnyMessage = Message | ChannelMessage`, `MessageOf<C>`.
- **One message, the channel's own payload when needed.** The common fields (text, media,
  buttons) cover a one-time code or an alert on every channel; a rich message of one platform
  (Block Kit, an Adaptive Card, a Discord embed, a WhatsApp template) is passed as that
  platform's payload, typed, rather than squeezed into a model that fits none.
- **No phone-number library.** E.164 validation and the segments of an SMS are small enough to
  write and test here, rather than bundling libphonenumber-js.

## The rules of a channel

E.164 normalization with a default country; the encoding (GSM-7 or UCS-2) and the segments of an SMS
(160/153, 70/67), counted before it is sent; the WhatsApp template, required outside the window;
text escaped for the markup of its channel (Slack's mrkdwn, Telegram's HTML, Discord's Markdown) and
mentions of everyone off unless allowed; the size limits of each channel checked before a send
rather than learned from a 400.
