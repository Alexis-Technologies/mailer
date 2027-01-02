// Ported from upyo v0.7.0 (packages/sendgrid/src/sendgrid-transport.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const { generateId } = require('../core/id.js');
const { createSendGridConfig } = require('./config.js');
const { refusedCheck, verifyByRequest } = require('../internal/verify.js');
const { SendGridHttpClient } = require('./http-client.js');
const { isCallerAbort, providerFailure } = require('../internal/api-client.js');
const { convertMessage } = require('./message-converter.js');
const { INSPECT, inspectRedacted, redactSecrets } = require('../internal/redact.js');
const { sendConcurrently } = require('../internal/batch.js');

const scopesOf = (body) => {
  try {
    return JSON.parse(body).scopes;
  } catch {
    return undefined;
  }
};

// SendGrid transport implementation for sending emails via SendGrid API.
//
// This transport provides efficient email delivery using SendGrid's v3 HTTP API,
// with support for authentication, retry logic, and batch sending capabilities.
class SendGridTransport {
  id = 'sendgrid';

  // The resolved SendGrid configuration used by this transport.
  config;

  httpClient;

  // Creates a new SendGrid transport instance.
  constructor(config) {
    this.config = createSendGridConfig(config);
    this.httpClient = new SendGridHttpClient(this.config);
  }

  // Leaves the credentials of the configuration out of `JSON.stringify()`.
  toJSON() {
    return redactSecrets(this);
  }

  // Leaves the credentials of the configuration out of `util.inspect()`, and
  // so out of `console.log()` and of loggers that inspect what they log.
  [INSPECT](_depth, options, inspect) {
    return inspectRedacted(this, options, inspect);
  }

  // Verifies the API key with the scopes it has (`GET /v3/scopes`), and that
  // one of them is `mail.send`.
  async verify(options) {
    options?.signal?.throwIfAborted();
    await verifyByRequest({
      provider: 'SendGrid',
      send: (signal) =>
        this.httpClient.fetchWithAuth(`${this.config.baseUrl}/scopes`, { method: 'GET' }, signal),
      check: (status, body) => {
        if (status < 200 || status > 299) return false;
        const scopes = scopesOf(body);
        if (!Array.isArray(scopes) || !scopes.includes('mail.send')) {
          throw refusedCheck(
            'SendGrid',
            'The SendGrid API key has no mail.send scope, so it may not send mail.',
            { statusCode: status },
          );
        }
        return true;
      },
      retries: this.config.retries,
      timeoutMs: this.config.timeout,
      signal: options?.signal,
      log: this.httpClient.log,
    });
  }

  // Sends a single email message via SendGrid API.
  //
  // This method converts the message to SendGrid format, makes an HTTP request
  // to the SendGrid API, and returns a receipt with the result.
  async send(message, options) {
    options?.signal?.throwIfAborted();

    try {
      const mailData = await convertMessage(message, this.config, options?.signal);

      options?.signal?.throwIfAborted();

      const response = await this.httpClient.sendMessage(
        mailData,
        options?.signal,
        options?.onRetry,
      );

      // SendGrid returns 202 for successful sends, but doesn't provide a message ID
      // in the response body. We'll generate a synthetic ID based on the response.
      const messageId = this.extractMessageId(response);

      return {
        successful: true,
        messageId,
        provider: 'sendgrid',
      };
    } catch (error) {
      if (isCallerAbort(error, options?.signal)) {
        throw error;
      }
      return providerFailure('sendgrid', error);
    }
  }

  // Sends multiple email messages efficiently via SendGrid API.
  //
  // This method sends each message individually but provides a streamlined
  // interface for processing multiple messages. Each message is sent as a
  // separate API request to SendGrid.
  async *sendMany(messages, options) {
    options?.signal?.throwIfAborted();
    yield* sendConcurrently(
      messages,
      this.config.concurrency,
      (message) => this.send(message, options),
      options?.signal,
    );
  }

  // Extracts or generates a message ID from the SendGrid response.
  //
  // SendGrid doesn't return a message ID in the response body for successful sends,
  // so we generate a synthetic ID based on timestamp and some response data.
  extractMessageId(response) {
    // Check if there's an X-Message-Id header (SendGrid sometimes provides this)
    const messageIdHeader =
      response.headers?.['x-message-id'] || response.headers?.['X-Message-Id'];

    if (messageIdHeader) {
      return messageIdHeader;
    }

    // A synthetic message ID, under a prefix that tells it from SendGrid's.
    return `sendgrid-${generateId('receipt-id', this.config.generateId)}`;
  }
}

module.exports = { SendGridTransport };
