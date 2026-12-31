// Not ported: the token of a bot of the Bot Framework, asked for with the
// client credentials of its app at the endpoint of Microsoft Entra.

const { createClientCredentialsAuth } = require('../internal/client-credentials.js');

// Makes the token source of a bot.
const createBotAuth = (config) =>
  createClientCredentialsAuth(config, {
    provider: 'Microsoft',
    owner: 'the bot',
    form: {
      client_id: config.bot.appId,
      client_secret: config.bot.clientSecret,
      scope: config.scope,
    },
  });

module.exports = { createBotAuth };
