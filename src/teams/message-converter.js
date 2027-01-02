// Ported from @thinwrap/notifications v1.2.0 (src/providers/ms-teams/ms-teams.connector.ts):
// a message of Teams as the Adaptive Card of a webhook, in the envelope of an
// activity (`{ type: 'message', attachments: [{ contentType, content }] }`).
// https://github.com/thinwrap/notifications-ts — MIT, Copyright 2026 Dmitry Polyanovsky & contributors
// Changed in the port: the same activity goes to a conversation of a bot,
// its text alone when it has no button or picture; a picture is an Image of
// the card and a button an action; a message over the 28 KB of a webhook, or
// the 100 KB of a bot, is refused before the request. visulima sent a
// MessageCard of the Office 365 connectors, whose buttons the webhooks of
// Workflows that replace them do not run (V13).

const { Buffer } = require('node:buffer');
const { InvalidMessageError } = require('../internal/channel/failure.js');
const { keepLines } = require('../internal/channel/lines.js');
const { RefusalError } = require('../internal/refusal.js');

const CARD_TYPE = 'application/vnd.microsoft.card.adaptive';
const CARD_SCHEMA = 'http://adaptivecards.io/schemas/adaptive-card.json';
const MAX_WEBHOOK_BYTES = 28 * 1024;
// Teams counts what a bot sends in UTF-16, two bytes a character.
const MAX_BOT_BYTES = 100 * 1024;

const invalid = (message) => new InvalidMessageError(`Teams: ${message}`);
const unsupported = (message) => new RefusalError(`Teams: ${message}`);

const actionOf = (button) => {
  if (button.type === 'url') return { type: 'Action.OpenUrl', title: button.text, url: button.url };
  if (button.type === 'reply') {
    return { type: 'Action.Submit', title: button.text, data: { id: button.id } };
  }
  throw unsupported('a button of a card opens a link or submits its id.');
};

const cardOf = (message) => {
  const body = [];
  if (message.text !== undefined) body.push({ type: 'TextBlock', text: message.text, wrap: true });
  const media = message.media ?? [];
  if (media.length > 1) throw unsupported('a card carries one picture.');
  const picture = media[0];
  if (picture !== undefined) {
    if (
      picture.url === undefined ||
      (picture.contentType !== undefined && !picture.contentType.startsWith('image/'))
    ) {
      throw unsupported('a medium is a picture at its URL.');
    }
    body.push(
      picture.caption === undefined
        ? { type: 'Image', url: picture.url }
        : { type: 'Image', url: picture.url, altText: picture.caption },
    );
  }
  const card = { type: 'AdaptiveCard', $schema: CARD_SCHEMA, version: '1.4', body };
  if (message.buttons !== undefined) {
    card.actions = [];
    for (const button of message.buttons) card.actions.push(actionOf(button));
  }
  return card;
};

const isMentioning = (mentions) =>
  mentions !== undefined &&
  (mentions.everyone === true || mentions.users?.length > 0 || mentions.roles?.length > 0);

// The activity of a message: to the webhook without `to`, or to the
// conversation of a bot.
const convertMessage = (message) => {
  if (message.channel !== 'teams') {
    throw unsupported(
      `the transport sends messages of Teams, not of ${message.channel ?? 'email'}.`,
    );
  }
  if (isMentioning(message.mentions)) {
    throw unsupported('a mention of Teams is an entity of the payload, with its <at> in the text.');
  }
  const toWebhook = message.to === undefined;
  const plain =
    !toWebhook &&
    message.buttons === undefined &&
    (message.media === undefined || message.media.length === 0);
  const body = plain
    ? { type: 'message' }
    : { type: 'message', attachments: [{ contentType: CARD_TYPE, content: cardOf(message) }] };
  if (plain && message.text !== undefined) {
    // A card keeps the lines of its text, and a text of Markdown joins them.
    body.text = keepLines(message.text);
    body.textFormat = 'markdown';
  }
  if (message.payload !== undefined) Object.assign(body, message.payload);
  const json = JSON.stringify(body);
  if (toWebhook && Buffer.byteLength(json) > MAX_WEBHOOK_BYTES) {
    throw invalid(`the message is more than the ${MAX_WEBHOOK_BYTES} bytes of a webhook.`);
  }
  if (!toWebhook && json.length * 2 > MAX_BOT_BYTES) {
    throw invalid(`the message is more than the ${MAX_BOT_BYTES} bytes of a bot, in UTF-16.`);
  }
  return { toWebhook, body };
};

module.exports = { convertMessage };
