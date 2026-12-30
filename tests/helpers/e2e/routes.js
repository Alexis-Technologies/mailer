// Not ported: the routes of the live runs, a way each of sending a channel
// through a provider: its transport and the way it signs in. A route is run on
// a real account by `pnpm test:live <id>`, and a provider is released once
// every route of it has passed (CLAUDE.md, Release process).
const { createChannelMessage } = require('../../../src/channels/index.js');
const { TELEGRAM_ROUTES } = require('./telegram.js');

const env = process.env;

// Each route: its id, the subpath and the channel it runs, the variables it
// needs, its configuration from them, one whose credentials the provider
// refuses, and the messages of its channel, which drop the fields the route
// does not send. What a route of a file of its own may add: `invalid`, a
// message to a recipient that is none; `help`, where a person finds a
// variable; `found` and `discover`, the variables the run finds itself; and
// `cases`, tests of what this provider alone does.
const ROUTES = [
  ...TELEGRAM_ROUTES,
  {
    id: 'slack-bot',
    name: 'Slack',
    subpath: 'slack',
    channel: 'slack',
    Transport: require('../../../src/slack/index.js').SlackTransport,
    needs: ['SLACK_BOT_TOKEN', 'SLACK_CHANNEL'],
    config: () => ({ botToken: env.SLACK_BOT_TOKEN }),
    refused: () => ({ botToken: 'xoxb-0000000000-0000000000000-invalid' }),
    message: (fields) =>
      createChannelMessage({ channel: 'slack', to: env.SLACK_CHANNEL, ...fields }),
    invalid: ({ text }) => createChannelMessage({ channel: 'slack', to: 'C00000000', text }),
  },
  {
    id: 'slack-webhook',
    name: 'Slack webhook',
    subpath: 'slack',
    channel: 'slack',
    Transport: require('../../../src/slack/index.js').SlackTransport,
    needs: ['SLACK_WEBHOOK_URL'],
    config: () => ({ webhookUrl: env.SLACK_WEBHOOK_URL }),
    refused: () => ({ webhookUrl: 'https://hooks.slack.com/services/T000/B000/invalid' }),
    message: (fields) => createChannelMessage({ channel: 'slack', ...fields }),
  },
  {
    id: 'discord-bot',
    name: 'Discord',
    subpath: 'discord',
    channel: 'discord',
    Transport: require('../../../src/discord/index.js').DiscordTransport,
    needs: ['DISCORD_BOT_TOKEN', 'DISCORD_CHANNEL_ID'],
    config: () => ({ botToken: env.DISCORD_BOT_TOKEN }),
    refused: () => ({ botToken: 'MTAwMDAwMDAwMDAwMDAwMDAw.invalid.invalid' }),
    message: (fields) =>
      createChannelMessage({ channel: 'discord', to: env.DISCORD_CHANNEL_ID, ...fields }),
    invalid: ({ text }) => createChannelMessage({ channel: 'discord', to: '1', text }),
  },
  {
    id: 'discord-webhook',
    name: 'Discord webhook',
    subpath: 'discord',
    channel: 'discord',
    Transport: require('../../../src/discord/index.js').DiscordTransport,
    needs: ['DISCORD_WEBHOOK_URL'],
    config: () => ({ webhookUrl: env.DISCORD_WEBHOOK_URL }),
    refused: () => ({ webhookUrl: 'https://discord.com/api/webhooks/1/invalid' }),
    message: (fields) => createChannelMessage({ channel: 'discord', ...fields }),
  },
  {
    id: 'fcm',
    name: 'FCM',
    subpath: 'fcm',
    channel: 'push',
    Transport: require('../../../src/fcm/index.js').FcmTransport,
    needs: ['FCM_SERVICE_ACCOUNT', 'FCM_TOKEN'],
    config: () => ({ serviceAccount: JSON.parse(env.FCM_SERVICE_ACCOUNT) }),
    // The account of the project with a key Google never issued.
    refused: () => ({
      serviceAccount: {
        ...JSON.parse(env.FCM_SERVICE_ACCOUNT),
        private_key: require('node:crypto')
          .generateKeyPairSync('rsa', { modulusLength: 2048 })
          .privateKey.export({ type: 'pkcs8', format: 'pem' }),
      },
    }),
    message: ({ text, media }) =>
      createChannelMessage({
        channel: 'push',
        to: { token: env.FCM_TOKEN },
        title: '@alexify/mailer',
        text,
        media: media?.slice(0, 1),
      }),
  },
  {
    id: 'meta-whatsapp',
    name: 'WhatsApp',
    subpath: 'meta',
    channel: 'whatsapp',
    Transport: require('../../../src/meta/index.js').MetaTransport,
    // The test number of a business, and a number it may write to.
    needs: ['WHATSAPP_ACCESS_TOKEN', 'WHATSAPP_PHONE_NUMBER_ID', 'WHATSAPP_TO'],
    config: () => ({
      accessToken: env.WHATSAPP_ACCESS_TOKEN,
      whatsapp: { phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID },
    }),
    refused: () => ({
      accessToken: 'EAAGinvalid',
      whatsapp: { phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID },
    }),
    // Outside the window of the test number, the template every account has.
    message: () =>
      createChannelMessage({
        channel: 'whatsapp',
        to: env.WHATSAPP_TO,
        template: { name: 'hello_world', language: 'en_US' },
      }),
  },
  {
    id: 'meta-messenger',
    name: 'Messenger',
    subpath: 'meta',
    channel: 'messenger',
    Transport: require('../../../src/meta/index.js').MetaTransport,
    needs: ['MESSENGER_PAGE_ID', 'MESSENGER_PAGE_TOKEN', 'MESSENGER_PSID'],
    config: () => ({
      messenger: { pageId: env.MESSENGER_PAGE_ID, accessToken: env.MESSENGER_PAGE_TOKEN },
    }),
    refused: () => ({ messenger: { pageId: env.MESSENGER_PAGE_ID, accessToken: 'EAAGinvalid' } }),
    message: ({ text, buttons }) =>
      createChannelMessage({ channel: 'messenger', to: env.MESSENGER_PSID, text, buttons }),
  },
  {
    id: 'meta-instagram',
    name: 'Instagram',
    subpath: 'meta',
    channel: 'instagram',
    Transport: require('../../../src/meta/index.js').MetaTransport,
    needs: ['INSTAGRAM_ACCESS_TOKEN', 'INSTAGRAM_ACCOUNT_ID', 'INSTAGRAM_IGSID'],
    config: () => ({
      accessToken: env.INSTAGRAM_ACCESS_TOKEN,
      instagram: { accountId: env.INSTAGRAM_ACCOUNT_ID },
    }),
    refused: () => ({
      accessToken: 'EAAGinvalid',
      instagram: { accountId: env.INSTAGRAM_ACCOUNT_ID },
    }),
    message: ({ text }) =>
      createChannelMessage({ channel: 'instagram', to: env.INSTAGRAM_IGSID, text }),
  },
  {
    id: 'twilio-sms',
    name: 'Twilio',
    subpath: 'twilio',
    channel: 'sms',
    Transport: require('../../../src/twilio/index.js').TwilioTransport,
    needs: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_FROM', 'TWILIO_TO'],
    config: () => ({
      accountSid: env.TWILIO_ACCOUNT_SID,
      authToken: env.TWILIO_AUTH_TOKEN,
      from: env.TWILIO_FROM,
    }),
    refused: () => ({
      accountSid: env.TWILIO_ACCOUNT_SID,
      authToken: 'invalid',
      from: env.TWILIO_FROM,
    }),
    message: ({ text, media }) =>
      createChannelMessage({
        channel: 'sms',
        to: env.TWILIO_TO,
        text,
        media: media?.filter((medium) => medium.url !== undefined),
      }),
  },
  {
    // WhatsApp through Twilio: its sandbox, or a sender it approved.
    id: 'twilio-whatsapp',
    name: 'Twilio WhatsApp',
    subpath: 'twilio',
    channel: 'whatsapp',
    Transport: require('../../../src/twilio/index.js').TwilioTransport,
    needs: [
      'TWILIO_ACCOUNT_SID',
      'TWILIO_AUTH_TOKEN',
      'TWILIO_WHATSAPP_FROM',
      'TWILIO_WHATSAPP_TO',
    ],
    config: () => ({
      accountSid: env.TWILIO_ACCOUNT_SID,
      authToken: env.TWILIO_AUTH_TOKEN,
      whatsappFrom: env.TWILIO_WHATSAPP_FROM,
    }),
    refused: () => ({
      accountSid: env.TWILIO_ACCOUNT_SID,
      authToken: 'invalid',
      whatsappFrom: env.TWILIO_WHATSAPP_FROM,
    }),
    message: ({ text }) =>
      createChannelMessage({ channel: 'whatsapp', to: env.TWILIO_WHATSAPP_TO, text }),
  },
  {
    id: 'twilio-rcs',
    name: 'Twilio RCS',
    subpath: 'twilio',
    channel: 'rcs',
    Transport: require('../../../src/twilio/index.js').TwilioTransport,
    needs: ['TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_RCS_FROM', 'TWILIO_RCS_TO'],
    config: () => ({
      accountSid: env.TWILIO_ACCOUNT_SID,
      authToken: env.TWILIO_AUTH_TOKEN,
      rcsFrom: env.TWILIO_RCS_FROM,
    }),
    refused: () => ({
      accountSid: env.TWILIO_ACCOUNT_SID,
      authToken: 'invalid',
      rcsFrom: env.TWILIO_RCS_FROM,
    }),
    message: ({ text }) => createChannelMessage({ channel: 'rcs', to: env.TWILIO_RCS_TO, text }),
  },
  {
    id: 'aws-sms',
    name: 'AWS SMS',
    subpath: 'aws-sms',
    channel: 'sms',
    Transport: require('../../../src/aws-sms/index.js').AwsSmsTransport,
    // A number the sandbox verified, and the credentials of the account.
    needs: ['AWS_SMS_ACCESS_KEY_ID', 'AWS_SMS_SECRET_ACCESS_KEY', 'AWS_SMS_REGION', 'AWS_SMS_TO'],
    config: () => ({
      credentials: {
        accessKeyId: env.AWS_SMS_ACCESS_KEY_ID,
        secretAccessKey: env.AWS_SMS_SECRET_ACCESS_KEY,
      },
      region: env.AWS_SMS_REGION,
      ...(env.AWS_SMS_FROM && { originationIdentity: env.AWS_SMS_FROM }),
    }),
    refused: () => ({
      credentials: { accessKeyId: env.AWS_SMS_ACCESS_KEY_ID, secretAccessKey: 'invalid' },
      region: env.AWS_SMS_REGION,
    }),
    message: ({ text }) => createChannelMessage({ channel: 'sms', to: env.AWS_SMS_TO, text }),
  },
  {
    id: 'vonage',
    name: 'Vonage',
    subpath: 'vonage',
    channel: 'sms',
    Transport: require('../../../src/vonage/index.js').VonageTransport,
    needs: ['VONAGE_API_KEY', 'VONAGE_API_SECRET', 'VONAGE_FROM', 'VONAGE_TO'],
    config: () => ({
      apiKey: env.VONAGE_API_KEY,
      apiSecret: env.VONAGE_API_SECRET,
      from: env.VONAGE_FROM,
    }),
    refused: () => ({ apiKey: env.VONAGE_API_KEY, apiSecret: 'invalid', from: env.VONAGE_FROM }),
    message: ({ text }) => createChannelMessage({ channel: 'sms', to: env.VONAGE_TO, text }),
  },
  {
    id: 'infobip',
    name: 'Infobip',
    subpath: 'infobip',
    channel: 'sms',
    Transport: require('../../../src/infobip/index.js').InfobipTransport,
    needs: ['INFOBIP_API_KEY', 'INFOBIP_BASE_URL', 'INFOBIP_TO'],
    config: () => ({
      apiKey: env.INFOBIP_API_KEY,
      baseUrl: env.INFOBIP_BASE_URL,
      ...(env.INFOBIP_FROM && { from: env.INFOBIP_FROM }),
    }),
    refused: () => ({ apiKey: 'invalid', baseUrl: env.INFOBIP_BASE_URL }),
    // The validity period too, which the unit suite cannot check against
    // Infobip itself.
    message: ({ text }) =>
      createChannelMessage({
        channel: 'sms',
        to: env.INFOBIP_TO,
        text,
        expiresAt: new Date(Date.now() + 10 * 60_000),
      }),
  },
  {
    id: 'sinch',
    name: 'Sinch',
    subpath: 'sinch',
    channel: 'sms',
    Transport: require('../../../src/sinch/index.js').SinchTransport,
    needs: ['SINCH_SERVICE_PLAN_ID', 'SINCH_API_TOKEN', 'SINCH_TO'],
    config: () => ({
      servicePlanId: env.SINCH_SERVICE_PLAN_ID,
      apiToken: env.SINCH_API_TOKEN,
      ...(env.SINCH_REGION && { region: env.SINCH_REGION }),
      ...(env.SINCH_FROM && { from: env.SINCH_FROM }),
    }),
    refused: () => ({
      servicePlanId: env.SINCH_SERVICE_PLAN_ID,
      apiToken: 'invalid',
      ...(env.SINCH_REGION && { region: env.SINCH_REGION }),
    }),
    message: ({ text }) =>
      createChannelMessage({
        channel: 'sms',
        to: env.SINCH_TO,
        text,
        expiresAt: new Date(Date.now() + 10 * 60_000),
      }),
  },
  {
    id: 'apns',
    name: 'APNs',
    subpath: 'apns',
    channel: 'push',
    Transport: require('../../../src/apns/index.js').ApnsTransport,
    // The key of the team (its .p8), the bundle id, and the token of a device
    // of the environment (sandbox for a build of Xcode).
    needs: ['APNS_TEAM_ID', 'APNS_KEY_ID', 'APNS_PRIVATE_KEY', 'APNS_TOPIC', 'APNS_DEVICE_TOKEN'],
    config: () => ({
      teamId: env.APNS_TEAM_ID,
      keyId: env.APNS_KEY_ID,
      privateKey: env.APNS_PRIVATE_KEY,
      topic: env.APNS_TOPIC,
      environment: env.APNS_ENVIRONMENT ?? 'sandbox',
    }),
    // The team and the key with a key Apple never issued.
    refused: () => ({
      teamId: env.APNS_TEAM_ID,
      keyId: env.APNS_KEY_ID,
      privateKey: require('node:crypto').generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
        .privateKey,
      topic: env.APNS_TOPIC,
      environment: env.APNS_ENVIRONMENT ?? 'sandbox',
    }),
    message: ({ text }) =>
      createChannelMessage({
        channel: 'push',
        to: { token: env.APNS_DEVICE_TOKEN },
        title: '@alexify/mailer',
        text,
      }),
  },
  {
    id: 'rbm',
    name: 'RBM',
    subpath: 'rbm',
    channel: 'rcs',
    Transport: require('../../../src/rbm/index.js').RbmTransport,
    // The service account of an agent, and a device of a tester it invited.
    needs: ['RBM_SERVICE_ACCOUNT', 'RBM_AGENT_ID', 'RBM_TO'],
    config: () => ({
      serviceAccount: JSON.parse(env.RBM_SERVICE_ACCOUNT),
      agentId: env.RBM_AGENT_ID,
      ...(env.RBM_REGION && { region: env.RBM_REGION }),
    }),
    // The account with a key Google never issued.
    refused: () => ({
      serviceAccount: {
        ...JSON.parse(env.RBM_SERVICE_ACCOUNT),
        private_key: require('node:crypto')
          .generateKeyPairSync('rsa', { modulusLength: 2048 })
          .privateKey.export({ type: 'pkcs8', format: 'pem' }),
      },
      agentId: env.RBM_AGENT_ID,
    }),
    message: ({ text, buttons, media }) =>
      createChannelMessage({ channel: 'rcs', to: env.RBM_TO, text, buttons, media }),
  },
  {
    id: 'viber',
    name: 'Viber',
    subpath: 'viber',
    channel: 'viber',
    Transport: require('../../../src/viber/index.js').ViberTransport,
    // The token of a bot, and the id of a user subscribed to it.
    needs: ['VIBER_AUTH_TOKEN', 'VIBER_TO'],
    config: () => ({ authToken: env.VIBER_AUTH_TOKEN, sender: { name: 'mailer e2e' } }),
    refused: () => ({
      authToken: '445da6az1s345z78-dazcczb2542zv51a-e0vc5fva17480im9',
      sender: { name: 'mailer e2e' },
    }),
    message: ({ text, buttons, media }) =>
      createChannelMessage({ channel: 'viber', to: env.VIBER_TO, text, buttons, media }),
  },
  {
    id: 'teams-webhook',
    name: 'Teams',
    subpath: 'teams',
    channel: 'teams',
    Transport: require('../../../src/teams/index.js').TeamsTransport,
    // The URL of a webhook of Workflows that posts to a channel.
    needs: ['TEAMS_WEBHOOK_URL'],
    config: () => ({ webhookUrl: env.TEAMS_WEBHOOK_URL }),
    // A workflow that does not exist: Azure refuses its signature.
    refused: () => ({ webhookUrl: env.TEAMS_WEBHOOK_URL.replace(/sig=[^&]+/, 'sig=invalid') }),
    message: ({ text, buttons, media }) =>
      createChannelMessage({ channel: 'teams', text, buttons, media }),
  },
  {
    id: 'teams-bot',
    name: 'Teams bot',
    subpath: 'teams',
    channel: 'teams',
    Transport: require('../../../src/teams/index.js').TeamsTransport,
    // The app of a bot, and a conversation it is in (from an activity it got).
    needs: ['TEAMS_APP_ID', 'TEAMS_CLIENT_SECRET', 'TEAMS_SERVICE_URL', 'TEAMS_CONVERSATION_ID'],
    config: () => ({
      bot: {
        appId: env.TEAMS_APP_ID,
        clientSecret: env.TEAMS_CLIENT_SECRET,
        ...(env.TEAMS_TENANT_ID && { tenantId: env.TEAMS_TENANT_ID }),
      },
    }),
    refused: () => ({
      bot: {
        appId: env.TEAMS_APP_ID,
        clientSecret: 'invalid',
        ...(env.TEAMS_TENANT_ID && { tenantId: env.TEAMS_TENANT_ID }),
      },
    }),
    message: ({ text, buttons, media }) =>
      createChannelMessage({
        channel: 'teams',
        to: { serviceUrl: env.TEAMS_SERVICE_URL, conversationId: env.TEAMS_CONVERSATION_ID },
        text,
        buttons,
        media,
      }),
  },
  {
    id: 'google-chat-webhook',
    name: 'Google Chat',
    subpath: 'google-chat',
    channel: 'google-chat',
    Transport: require('../../../src/google-chat/index.js').GoogleChatTransport,
    // The URL of a webhook of a space.
    needs: ['GOOGLE_CHAT_WEBHOOK_URL'],
    config: () => ({ webhookUrl: env.GOOGLE_CHAT_WEBHOOK_URL }),
    refused: () => ({
      webhookUrl: env.GOOGLE_CHAT_WEBHOOK_URL.replace(/token=[^&]+/, 'token=invalid'),
    }),
    message: ({ text, buttons, media }) =>
      createChannelMessage({
        channel: 'google-chat',
        text,
        buttons: buttons?.filter((button) => button.type === 'url'),
        media,
      }),
  },
  {
    id: 'google-chat-app',
    name: 'Google Chat app',
    subpath: 'google-chat',
    channel: 'google-chat',
    Transport: require('../../../src/google-chat/index.js').GoogleChatTransport,
    // The service account of a Chat app, and a space it was added to.
    needs: ['GOOGLE_CHAT_SERVICE_ACCOUNT', 'GOOGLE_CHAT_SPACE'],
    config: () => ({ serviceAccount: JSON.parse(env.GOOGLE_CHAT_SERVICE_ACCOUNT) }),
    refused: () => ({
      serviceAccount: {
        ...JSON.parse(env.GOOGLE_CHAT_SERVICE_ACCOUNT),
        private_key: require('node:crypto')
          .generateKeyPairSync('rsa', { modulusLength: 2048 })
          .privateKey.export({ type: 'pkcs8', format: 'pem' }),
      },
    }),
    message: ({ text, buttons, media }) =>
      createChannelMessage({
        channel: 'google-chat',
        to: env.GOOGLE_CHAT_SPACE,
        text,
        buttons: buttons?.filter((button) => button.type === 'url'),
        media,
      }),
  },
  {
    id: 'turbosms-sms',
    name: 'TurboSMS',
    subpath: 'turbosms',
    channel: 'sms',
    Transport: require('../../../src/turbosms/index.js').TurboSmsTransport,
    needs: ['TURBOSMS_TOKEN', 'TURBOSMS_SENDER', 'TURBOSMS_TO'],
    config: () => ({ token: env.TURBOSMS_TOKEN, sender: env.TURBOSMS_SENDER }),
    refused: () => ({ token: 'invalid', sender: env.TURBOSMS_SENDER }),
    message: ({ text }) => createChannelMessage({ channel: 'sms', to: env.TURBOSMS_TO, text }),
  },
  {
    id: 'alphasms-sms',
    name: 'AlphaSMS',
    subpath: 'alphasms',
    channel: 'sms',
    Transport: require('../../../src/alphasms/index.js').AlphaSmsTransport,
    needs: ['ALPHASMS_API_KEY', 'ALPHASMS_SENDER', 'ALPHASMS_TO'],
    config: () => ({ apiKey: env.ALPHASMS_API_KEY, sender: env.ALPHASMS_SENDER }),
    refused: () => ({ apiKey: 'invalid', sender: env.ALPHASMS_SENDER }),
    message: ({ text }) => createChannelMessage({ channel: 'sms', to: env.ALPHASMS_TO, text }),
  },
  {
    id: 'turbosms-viber',
    name: 'TurboSMS Viber',
    subpath: 'turbosms',
    channel: 'viber',
    Transport: require('../../../src/turbosms/index.js').TurboSmsTransport,
    needs: ['TURBOSMS_TOKEN', 'TURBOSMS_VIBER_SENDER', 'TURBOSMS_TO'],
    config: () => ({ token: env.TURBOSMS_TOKEN, viberSender: env.TURBOSMS_VIBER_SENDER }),
    refused: () => ({ token: 'invalid', viberSender: env.TURBOSMS_VIBER_SENDER }),
    message: ({ text }) => createChannelMessage({ channel: 'viber', to: env.TURBOSMS_TO, text }),
  },
  {
    id: 'alphasms-viber',
    name: 'AlphaSMS Viber',
    subpath: 'alphasms',
    channel: 'viber',
    Transport: require('../../../src/alphasms/index.js').AlphaSmsTransport,
    needs: ['ALPHASMS_API_KEY', 'ALPHASMS_VIBER_SENDER', 'ALPHASMS_TO'],
    config: () => ({ apiKey: env.ALPHASMS_API_KEY, viberSender: env.ALPHASMS_VIBER_SENDER }),
    refused: () => ({ apiKey: 'invalid', viberSender: env.ALPHASMS_VIBER_SENDER }),
    message: ({ text }) => createChannelMessage({ channel: 'viber', to: env.ALPHASMS_TO, text }),
  },
  {
    id: 'smsclub',
    name: 'SMS Club',
    subpath: 'smsclub',
    channel: 'sms',
    Transport: require('../../../src/smsclub/index.js').SmsClubTransport,
    needs: ['SMSCLUB_TOKEN', 'SMSCLUB_SENDER', 'SMSCLUB_TO'],
    config: () => ({ token: env.SMSCLUB_TOKEN, sender: env.SMSCLUB_SENDER }),
    refused: () => ({ token: 'invalid', sender: env.SMSCLUB_SENDER }),
    message: ({ text }) => createChannelMessage({ channel: 'sms', to: env.SMSCLUB_TO, text }),
  },
  {
    id: 'webpush',
    name: 'Web Push',
    subpath: 'webpush',
    channel: 'push',
    Transport: require('../../../src/webpush/index.js').WebPushTransport,
    // The keys the browser subscribed with, and the JSON of its subscription.
    needs: ['WEBPUSH_VAPID_PUBLIC_KEY', 'WEBPUSH_VAPID_PRIVATE_KEY', 'WEBPUSH_SUBSCRIPTION'],
    config: () => ({
      vapid: {
        subject: 'mailto:e2e@example.com',
        publicKey: env.WEBPUSH_VAPID_PUBLIC_KEY,
        privateKey: env.WEBPUSH_VAPID_PRIVATE_KEY,
      },
    }),
    // Another pair: the push service refuses a JWT of a key the browser did
    // not subscribe with.
    refused: () => {
      const other = require('node:crypto').createECDH('prime256v1');
      other.generateKeys();
      return {
        vapid: {
          subject: 'mailto:e2e@example.com',
          publicKey: other.getPublicKey().toString('base64url'),
          privateKey: other.getPrivateKey().toString('base64url'),
        },
      };
    },
    message: ({ text, media }) =>
      createChannelMessage({
        channel: 'push',
        to: JSON.parse(env.WEBPUSH_SUBSCRIPTION),
        title: '@alexify/mailer',
        text,
        media: media?.slice(0, 1),
      }),
  },
];

module.exports = { ROUTES };
