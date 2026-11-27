// Ported from upyo v0.7.0 (packages/resend/src/resend-transport.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const { createResendConfig } = require('./config.js');
const { verifyByRequest } = require('../internal/verify.js');
const { ResendHttpClient } = require('./http-client.js');
const { isCallerAbort, providerFailure } = require('../internal/api-client.js');
const {
  convertMessage,
  convertMessagesBatch,
  generateIdempotencyKey,
} = require('./message-converter.js');
const { INSPECT, inspectRedacted, redactSecrets } = require('../internal/redact.js');
const { chunks } = require('../internal/batch.js');

// Resend transport implementation for sending emails via Resend API.
//
// This transport provides efficient email delivery using Resend's HTTP API,
// with support for authentication, retry logic, batch sending capabilities,
// and idempotency for reliable delivery.
// The most messages a request of the batch API takes.
const MAX_BATCH_SIZE = 100;

// Resend answers a key that may only send with `restricted_api_key`.
const isRestrictedKey = (body) => {
  try {
    return JSON.parse(body).name === 'restricted_api_key';
  } catch {
    return false;
  }
};

class ResendTransport {
  id = 'resend';

  // The resolved Resend configuration used by this transport.
  config;

  httpClient;

  // Creates a new Resend transport instance.
  constructor(config) {
    this.config = createResendConfig(config);
    this.httpClient = new ResendHttpClient(this.config);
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

  // Verifies the API key with `GET /domains`.  A key that may only send,
  // which Resend answers with `restricted_api_key`, is verified too.
  async verify(options) {
    options?.signal?.throwIfAborted();
    await verifyByRequest({
      provider: 'Resend',
      send: (signal) =>
        this.httpClient.fetchWithAuth(`${this.config.baseUrl}/domains`, { method: 'GET' }, signal),
      check: (status, body) => status === 401 && isRestrictedKey(body),
      retries: this.config.retries,
      timeoutMs: this.config.timeout,
      signal: options?.signal,
      log: this.httpClient.log,
    });
  }

  // Sends a single email message via Resend API.
  //
  // This method converts the message to Resend format, makes an HTTP request
  // to the Resend API with automatic idempotency key generation, and returns
  // a receipt with the result.
  async send(message, options) {
    try {
      options?.signal?.throwIfAborted();

      // Use provided idempotency key or generate one for reliable delivery
      const idempotencyKey =
        message.idempotencyKey ?? generateIdempotencyKey(this.config.generateId);

      const emailData = await convertMessage(message, this.config, {
        signal: options?.signal,
      });

      options?.signal?.throwIfAborted();

      const response = await this.httpClient.sendMessage(
        emailData,
        options?.signal,
        idempotencyKey,
        options?.onRetry,
      );

      return {
        successful: true,
        messageId: response.id,
        provider: 'resend',
      };
    } catch (error) {
      if (isCallerAbort(error, options?.signal)) {
        throw error;
      }

      return providerFailure('resend', error);
    }
  }

  // Sends multiple email messages efficiently via Resend API.
  //
  // The messages are read 100 at a time, the most a batch request takes, so
  // that memory holds one chunk rather than the whole input.  A chunk whose
  // messages carry no attachments, tags or calendar goes in one batch request;
  // another is sent one message at a time.
  async *sendMany(messages, options) {
    options?.signal?.throwIfAborted();

    // Read as many messages as a batch request takes, and no more, before
    // sending them; each chunk goes through the batch API when all of its
    // messages can.
    for await (const chunk of chunks(messages, MAX_BATCH_SIZE)) {
      options?.signal?.throwIfAborted();
      yield* this.sendManyOptimized(chunk, options);
    }
  }

  // Optimized batch sending that chooses the best strategy based on message features.
  async *sendManyOptimized(messages, options) {
    if (messages.length === 0) {
      return;
    }

    // Check if messages are suitable for batch API
    const canUseBatch = this.canUseBatchApi(messages);

    if (canUseBatch) {
      yield* this.sendBatch(messages, options);
    } else {
      // Fall back to individual requests for messages with unsupported features
      for (const message of messages) {
        options?.signal?.throwIfAborted();
        yield await this.send(message, options);
      }
    }
  }

  // Sends a batch of messages using Resend's batch API.
  async *sendBatch(messages, options) {
    options?.signal?.throwIfAborted();

    try {
      // Use first message's idempotency key or generate one for reliable delivery
      const idempotencyKey =
        messages[0]?.idempotencyKey ?? generateIdempotencyKey(this.config.generateId);

      const batchData = await convertMessagesBatch(messages, this.config);

      options?.signal?.throwIfAborted();

      const response = await this.httpClient.sendBatch(
        batchData,
        options?.signal,
        idempotencyKey,
        options?.onRetry,
      );

      // Yield receipt for each message
      for (const result of response.data) {
        yield {
          successful: true,
          messageId: result.id,
          provider: 'resend',
        };
      }
    } catch (error) {
      if (isCallerAbort(error, options?.signal)) {
        throw error;
      }

      // If batch fails, yield error receipt for each message
      for (let i = 0; i < messages.length; i++) {
        yield providerFailure('resend', error);
      }
    }
  }

  // Checks if messages can use Resend's batch API.
  //
  // Batch API limitations:
  // - No attachments, and so no calendar
  // - No tags
  // - No scheduled sending
  canUseBatchApi(messages) {
    for (const message of messages) {
      // A message of a channel is refused alone, by its converter.
      if (message.channel !== undefined && message.channel !== 'email') return false;
      // A calendar becomes an attachment during conversion, which the batch
      // API forbids, and `sendBatch()` fails a whole chunk on one conversion
      // error.  Sending these individually keeps the failure — or the success
      // — confined to the message it belongs to.
      if (
        message.attachments.length > 0 ||
        message.tags.length > 0 ||
        message.metadata !== undefined ||
        (message.calendar !== undefined && message.calendar !== null) ||
        (message.scheduledAt !== undefined && message.scheduledAt !== null)
      ) {
        return false;
      }
    }
    return true;
  }
}

module.exports = { ResendTransport };
