// Ported from upyo v0.7.0 (packages/mock/src/mock-transport.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const { sleep } = require('../internal/sleep.js');
const { createFailedReceipt } = require('../core/receipt.js');
const { recipientOf } = require('../internal/channel/recipient.js');
const { createMockConfig } = require('./config.js');
const { MailerRangeError } = require('../core/errors.js');

const hasAddress = (addresses, email) => {
  if (addresses === undefined || addresses === null) return false;
  for (const address of addresses) {
    if (address.address === email) return true;
  }
  return false;
};

// A message without a channel is email, as 1.x made them.
const channelOf = (message) => message.channel ?? 'email';

// A mock transport implementation for testing purposes.
//
// This transport doesn't actually send emails but stores them in memory,
// making it useful for unit testing email functionality. It provides
// comprehensive testing capabilities including message verification,
// behavior simulation, and async utilities.
class MockTransport {
  id = 'mock';

  // The resolved configuration used by this mock transport.
  config;

  sentMessages = [];
  sentRawMessages = [];
  nextResponse = null;
  messageIdCounter = 1;

  // Creates a new MockTransport instance.
  constructor(config = {}) {
    this.config = createMockConfig(config);
  }

  // Sends a message, of email or of a channel, through the mock transport.
  //
  // The message is stored in memory and can be retrieved for testing verification.
  // Respects configured delays, failure rates, and response overrides.
  async send(message, options) {
    // Check for cancellation
    options?.signal?.throwIfAborted();

    // Apply delay if configured; an abort ends it with the signal's reason.
    await this.applyDelay(options?.signal);

    // Store the message
    this.sentMessages.push(message);

    // Determine response
    const response = this.getResponse();

    return response;
  }

  // Takes serialized MIME as `send()` takes a message: it is kept, apart from
  // the messages, and answered with the next response.
  async sendRaw(message, options) {
    options?.signal?.throwIfAborted();
    await this.applyDelay(options?.signal);
    this.sentRawMessages.push(message);
    return this.getResponse();
  }

  // Has nothing to verify, and resolves, unless the signal is aborted.
  async verify(options) {
    options?.signal?.throwIfAborted();
  }

  // The raw messages sent through sendRaw, in order.
  getSentRawMessages() {
    return [...this.sentRawMessages];
  }

  // Sends multiple email messages through the mock transport.
  //
  // Each message is processed sequentially using the send() method, respecting
  // all configured behavior including delays and failure rates.
  async *sendMany(messages, options) {
    for await (const message of messages) {
      options?.signal?.throwIfAborted();
      yield await this.send(message, options);
    }
  }

  // Get all messages that have been "sent" through this transport.
  getSentMessages() {
    return [...this.sentMessages];
  }

  // Get the last message that was sent, or undefined if no messages have been sent.
  getLastSentMessage() {
    return this.sentMessages[this.sentMessages.length - 1];
  }

  // Get the total number of messages that have been sent.
  getSentMessagesCount() {
    return this.sentMessages.length;
  }

  // Clear all stored messages.
  //
  // This removes all messages from the internal storage but does not
  // reset other configuration like delays or failure rates.
  clearSentMessages() {
    this.sentMessages = [];
    this.sentRawMessages = [];
  }

  // Set the response that will be returned for the next send operation.
  //
  // After being used once, it will revert to the default response.
  // This is useful for testing specific success or failure scenarios.
  setNextResponse(receipt) {
    this.nextResponse = receipt;
  }

  // Set the default response that will be returned for send operations.
  //
  // This response is used when no next response is set and random failures
  // are not triggered.
  setDefaultResponse(receipt) {
    this.config = {
      ...this.config,
      defaultResponse: receipt,
    };
  }

  // Set the failure rate (0.0 to 1.0). When set, sends will randomly fail
  // at the specified rate instead of using the configured responses.
  setFailureRate(rate) {
    if (rate < 0 || rate > 1) {
      throw new MailerRangeError('Failure rate must be between 0.0 and 1.0', {
        code: 'ALX_ERR_INVALID_CONFIG',
      });
    }
    this.config = {
      ...this.config,
      failureRate: rate,
    };
  }

  // Set a fixed delay in milliseconds for all send operations.
  //
  // This overrides any random delay range that was previously configured.
  setDelay(milliseconds) {
    if (milliseconds < 0) {
      throw new MailerRangeError('Delay must be non-negative', { code: 'ALX_ERR_INVALID_CONFIG' });
    }
    this.config = {
      ...this.config,
      delay: milliseconds,
      randomDelayRange: { min: 0, max: 0 },
    };
  }

  // Set a random delay range in milliseconds for send operations.
  //
  // This overrides any fixed delay that was previously configured.
  setRandomDelay(min, max) {
    if (min < 0 || max < 0 || min > max) {
      throw new MailerRangeError('Invalid delay range', { code: 'ALX_ERR_INVALID_CONFIG' });
    }
    this.config = {
      ...this.config,
      delay: 0,
      randomDelayRange: { min, max },
    };
  }

  // Find the first message matching the given predicate.
  findMessageBy(predicate) {
    for (const message of this.sentMessages) {
      if (predicate(message)) return message;
    }
    return undefined;
  }

  // Find all messages matching the given predicate.
  findMessagesBy(predicate) {
    const found = [];
    for (const message of this.sentMessages) {
      if (predicate(message)) found.push(message);
    }
    return found;
  }

  // Get all messages sent to a specific recipient.
  //
  // Searches the To, CC, and BCC recipients of email, and the `to` of a
  // message of a channel: a number or an id, or the token, topic, endpoint
  // or conversation it names.
  getMessagesTo(recipient) {
    const wanted = String(recipient);
    return this.findMessagesBy((message) => {
      if (channelOf(message) !== 'email') return recipientOf(message.to) === wanted;
      return (
        hasAddress(message.recipients, wanted) ||
        hasAddress(message.ccRecipients, wanted) ||
        hasAddress(message.bccRecipients, wanted)
      );
    });
  }

  // Get all messages of a channel, email among them.
  getMessagesByChannel(channel) {
    return this.findMessagesBy((message) => channelOf(message) === channel);
  }

  // Get all email messages with a specific subject; a message of another
  // channel has none.
  getMessagesBySubject(subject) {
    return this.findMessagesBy(
      (message) => channelOf(message) === 'email' && message.subject === subject,
    );
  }

  // Wait for a specific number of messages to be sent.
  //
  // This method polls the message count until the target is reached or
  // the timeout expires.  Useful for testing async email workflows where you
  // need to wait for messages to be sent.
  async waitForMessageCount(count, timeout = 5000) {
    const startTime = Date.now();

    while (this.sentMessages.length < count) {
      if (Date.now() - startTime > timeout) {
        throw new Error(`Timeout waiting for ${count} messages (got ${this.sentMessages.length})`);
      }
      // Wait a bit before checking again
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  // Wait for a message matching the given predicate.
  //
  // This method polls for a matching message until one is found or the timeout
  // expires.  Useful for testing async email workflows where you need to wait
  // for specific messages.
  async waitForMessage(predicate, timeout = 5000) {
    const startTime = Date.now();

    while (true) {
      const message = this.findMessageBy(predicate);
      if (message) {
        return message;
      }

      if (Date.now() - startTime > timeout) {
        throw new Error('Timeout waiting for message');
      }

      // Wait a bit before checking again
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  // Reset the transport to its initial state.
  //
  // Clears all messages, resets all configuration to defaults, and
  // resets the message ID counter. This is useful for test cleanup.
  reset() {
    this.sentMessages = [];
    this.sentRawMessages = [];
    this.nextResponse = null;
    this.config = createMockConfig();
    this.messageIdCounter = 1;
  }

  async applyDelay(signal) {
    let delayMs = this.config.delay;

    if (
      this.config.randomDelayRange &&
      (this.config.randomDelayRange.min > 0 || this.config.randomDelayRange.max > 0)
    ) {
      const { min, max } = this.config.randomDelayRange;
      delayMs = (this.config.random ?? Math.random)() * (max - min) + min;
    }

    if (delayMs > 0) {
      await sleep(delayMs, signal);
    }
  }

  getResponse() {
    // Check for random failure first
    if (
      this.config.failureRate > 0 &&
      (this.config.random ?? Math.random)() < this.config.failureRate
    ) {
      return createFailedReceipt('Simulated random failure', {
        provider: 'mock',
        category: 'unknown',
        code: 'mock.random_failure',
        retryable: true,
        attempts: 1,
      });
    }

    // Use next response if set
    if (this.nextResponse) {
      const response = this.nextResponse;
      this.nextResponse = null;
      return response;
    }

    // Use default response, generating unique message ID if successful
    if (this.config.defaultResponse.successful && this.config.generateUniqueMessageIds) {
      const { attempts, timestamp } = this.config.defaultResponse;
      return {
        successful: true,
        messageId: `mock-message-${this.messageIdCounter++}`,
        provider: 'mock',
        ...(attempts === undefined || attempts === null ? {} : { attempts }),
        ...(timestamp === undefined || timestamp === null ? {} : { timestamp }),
      };
    }

    return this.config.defaultResponse;
  }
}

module.exports = { MockTransport };
