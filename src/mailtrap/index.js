// Ported from upyo v0.7.0 (packages/mailtrap/src/index.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const { MailtrapTransport } = require('./mailtrap-transport.js');
const { createMailtrapConfig } = require('./config.js');
const {
  MailtrapApiError,
  MailtrapResponseError,
  MailtrapTimeoutError,
} = require('./http-client.js');

module.exports = {
  MailtrapTransport,
  createMailtrapConfig,
  MailtrapApiError,
  MailtrapResponseError,
  MailtrapTimeoutError,
};
