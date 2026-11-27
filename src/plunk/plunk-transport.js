// Ported from upyo v0.7.0 (packages/plunk/src/plunk-transport.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const { generateId } = require('../core/id.js');
const { createPlunkConfig } = require('./config.js');
const { PlunkHttpClient } = require('./http-client.js');
const { isCallerAbort, providerFailure } = require('../internal/api-client.js');
const { convertMessage } = require('./message-converter.js');
const { INSPECT, inspectRedacted, redactSecrets } = require('../internal/redact.js');
const { sendConcurrently } = require('../internal/batch.js');

// Plunk transport implementation for sending emails via Plunk API.
//
// This transport provides efficient email delivery using Plunk's HTTP API,
// with support for both cloud-hosted and self-hosted instances, authentication,
// retry logic, and batch sending capabilities.
class PlunkTransport {
  id = 'plunk';

  // The resolved Plunk configuration used by this transport.
  config;

  httpClient;

  // Creates a new Plunk transport instance.
  constructor(config) {
    this.config = createPlunkConfig(config);
    this.httpClient = new PlunkHttpClient(this.config);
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

  // Sends a single email message via Plunk API.
  //
  // This method converts the message to Plunk format, makes an HTTP request
  // to the Plunk API, and returns a receipt with the result.
  async send(message, options) {
    try {
      options?.signal?.throwIfAborted();

      const emailData = await convertMessage(message, this.config, options?.signal);

      options?.signal?.throwIfAborted();

      const response = await this.httpClient.sendMessage(
        emailData,
        options?.signal,
        options?.onRetry,
      );

      // Extract message ID from response
      const messageId = this.extractMessageId(response, message);

      return {
        successful: true,
        messageId,
        provider: 'plunk',
      };
    } catch (error) {
      if (isCallerAbort(error, options?.signal)) {
        throw error;
      }
      return providerFailure('plunk', error);
    }
  }

  // Sends multiple email messages efficiently via Plunk API.
  //
  // This method sends each message individually but provides a streamlined
  // interface for processing multiple messages. Each message is sent as a
  // separate API request to Plunk.
  async *sendMany(messages, options) {
    options?.signal?.throwIfAborted();
    yield* sendConcurrently(
      messages,
      this.config.concurrency,
      (message) => this.send(message, options),
      options?.signal,
    );
  }

  // Extracts or generates a message ID from the Plunk response.
  //
  // Plunk returns its email record ID in the response. This ID can be used to
  // correlate the send operation with webhook events.
  extractMessageId(response, _message) {
    const emailId = response.emails?.[0]?.email;
    if (emailId) {
      return emailId;
    }

    // Fallback: generate synthetic message ID.  Upstream put the first eight
    // characters of the recipient's local part into it, personal data that
    // receipts carry into logs.
    return `plunk-${generateId('receipt-id', this.config.generateId)}`;
  }
}

module.exports = { PlunkTransport };
