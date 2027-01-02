# Microsoft Teams

`@alexify/mailer/teams` posts to Microsoft Teams in two ways: to a channel
through a [webhook of Workflows](https://support.microsoft.com/office/create-incoming-webhooks-with-workflows-for-microsoft-teams-8ae491c7-0394-4861-ba59-055e33f75498),
whose URL is its credential, and to a conversation through a bot of the
[Bot Framework](https://learn.microsoft.com/microsoftteams/platform/bots/how-to/conversations/send-proactive-messages),
with the token of its app.

```js
const { TeamsTransport } = require('@alexify/mailer/teams');
const { createChannelMessage } = require('@alexify/mailer/channels');

const teams = new TeamsTransport({
  webhookUrl: process.env.TEAMS_WEBHOOK_URL,
  bot: {
    appId: process.env.TEAMS_APP_ID,
    clientSecret: process.env.TEAMS_CLIENT_SECRET,
    tenantId: process.env.TEAMS_TENANT_ID,
  },
});

// To the channel of the webhook: no `to`.
await teams.send(
  createChannelMessage({
    channel: 'teams',
    text: 'Deployed **v1.2.3**',
    buttons: [{ type: 'url', text: 'Open the run', url: 'https://ci.example.com/runs/1' }],
  }),
);
// { successful: true, messageId: 'webhook:…', provider: 'teams',
//   channel: 'teams', state: 'accepted' }

// To a conversation of the bot, by the reference an activity gave it.
await teams.send(
  createChannelMessage({
    channel: 'teams',
    to: { serviceUrl: activity.serviceUrl, conversationId: activity.conversation.id },
    text: 'Your report is ready',
  }),
);
// { successful: true, messageId: '1:…', provider: 'teams', channel: 'teams',
//   state: 'sent' }
```

## The webhook

A message without `to` goes to the webhook as an Adaptive Card 1.4 in the
envelope of an activity: its text a `TextBlock`, one picture by URL an
`Image`, its buttons actions (`Action.OpenUrl`, `Action.Submit` with the id of
a reply). A webhook of Workflows answers 202 before its flow posts the card,
so the receipt says `state: 'accepted'`, with an id of the transport's own,
as Teams gives none. A flow posts in its own time: cards sent one after
another may come to the channel in another order, so number them when it
matters. A button of a reply needs a workflow that handles the answer of a card;
the templates of Workflows only post, and whoever presses it is told "Unable to
reach app". A button that opens a link works.

Microsoft retired the webhooks of the Office 365 connectors
(`*.webhook.office.com`) in May 2026. Their address still answers 200, with
nothing in it: such a receipt fails as `deliveryUnknown`, as only the `1` of a
connector that lives says it posted. Make the webhook again in Workflows.

## The bot

A message with `to`, the `serviceUrl` and the `conversationId` of an
activity the bot got, goes through the Connector API
(`/v3/conversations/<id>/activities`), its text alone (Markdown) when it has
no button or picture, else the card. Markdown joins the lines of a paragraph,
so each is ended with two spaces, and a text keeps its lines as in a card. The token of the app is asked for with
its client credentials (at the tenant of `bot.tenantId`, or `botframework.com`
for a multi-tenant app, which Microsoft makes no more since 31 July 2025; `login.microsoftonline.us` and the scope of
`api.botframework.us` for GCC High and DoD, by a `tokenUrl` of `.us`), once, and
shared until five minutes before its end;
it goes only to a service URL of Teams (`smba.trafficmanager.net`, and the
clouds of government) or of the origins of `serviceUrls`, so that a reference
from elsewhere does not get it. A bot can write only to a conversation it is
in; the conversations it starts on its own, and the activities it receives,
are for a later release.

`verify()` asks for the token of the bot, which Microsoft makes only for the
secret of its app; a webhook cannot be checked without posting, so a transport
of a webhook alone verifies nothing.

## What goes

`payload` holds the fields of the activity over those (`attachments` for a
card of your own, `summary`, `channelData`). A mention is an entity of the
payload with its `<at>` in the text, so `mentions` is refused; so are a call
button, a medium that is no picture, and a message over the 28 KB of a webhook or
the 100 KB of a bot, before any request. Teams counts what a bot sends in
UTF-16, two bytes a character, and advises to keep it within 80 KB.

## Receipts

| Answer                                                                                      | Category                       |
| ------------------------------------------------------------------------------------------- | ------------------------------ |
| webhook: 401 (a wrong signature, `WorkflowNotFound`), 403, 404                              | `auth`                         |
| bot: `BotNotInConversationRoster`, `MessageWritesBlocked` (removed, or blocked by the user) | `blocked`                      |
| bot: `ConversationNotFound`, 404                                                            | `invalid-recipient`            |
| bot: 401                                                                                    | `auth`, the token dropped      |
| bot: 403                                                                                    | `configuration`                |
| 429                                                                                         | `rate-limit`, retried          |
| bot: 412                                                                                    | `service-unavailable`, retried |
| another 400, 413                                                                            | `validation`                   |

A 5xx, a timeout or a lost answer may come after the flow ran or the
activity was posted: its receipt is `deliveryUnknown`, never retried.
