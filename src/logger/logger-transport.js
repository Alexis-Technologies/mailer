// Ported from upyo v0.7.0 (packages/logtape/src/logtape-transport.ts), adapted to
// a pino-like logger passed in instead of LogTape's getLogger(category).
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const { inspect } = require('node:util');
const { generateId } = require('../core/id.js');
const { redactMessageRecipient } = require('../internal/channel/recipient.js');
const { redactRecipients } = require('../internal/redact-addresses.js');
const { warnLimited } = require('../internal/warn.js');
const { resolveLoggerTransportOptions } = require('./config.js');
const { PendingQueue } = require('./pending-queue.js');
const { isRawTransport } = require('../core/transport.js');
const { refuseRaw } = require('../internal/capabilities.js');
const { disposeOf, verifyWrapped } = require('../internal/decorator.js');

// A raw message has its envelope where a message has its recipients.
const isRawMessage = (message) =>
  message.envelope !== undefined &&
  message.envelope !== null &&
  (message.recipients === undefined || message.recipients === null);

// A message without a channel is email, as 1.x made them.
const channelOf = (message) => message.channel ?? 'email';

/**
 * Transport that records the delivery lifecycle of messages, of email or of a
 * channel, through a logger the application passes in: any pino-like logger
 * whose methods take the properties first and the message second
 * (`logger.info(properties, message)`).
 *
 * With no wrapped transport, this class acts as a log-only transport and
 * returns synthetic successful receipts.  When a transport is supplied, it
 * decorates that transport without changing its receipts or thrown errors.
 *
 * @typeParam TProviderId The provider id of the wrapped transport, or
 *                        `"logger"` in log-only mode.
 */
class LoggerTransport {
  /** Provider id used by receipts from this transport. */
  id;

  /** Fully resolved transport options. */
  config;

  logger;
  wrappedTransport;

  /**
   * Creates a logger transport.
   *
   * @param options The logger, and optional wrapped transport and logging
   *                configuration.
   * @throws {MailerTypeError} `ALX_ERR_INVALID_CONFIG` if the logger is
   *                     missing, or has no method for a configured level.
   */
  constructor(options) {
    this.config = resolveLoggerTransportOptions(options ?? {});
    this.wrappedTransport = this.config.transport;
    this.id = this.wrappedTransport?.id ?? 'logger';
    this.logger = this.config.logger;
  }

  /**
   * Sends one message while recording its delivery lifecycle.
   *
   * @param message The message to send, of email or of a channel.
   * @param options Optional transport options, including cancellation.
   * @returns The wrapped transport receipt, or a synthetic successful receipt
   *          in log-only mode.
   * @throws {DOMException} If the operation is aborted.
   * @throws {Error} If the wrapped transport throws an error.
   */
  send(message, options) {
    return this.sendOne(message, options, 'send');
  }

  /**
   * Sends serialized MIME through the wrapped transport while recording its
   * lifecycle, the envelope standing for the message.  A wrapped transport
   * without `sendRaw()` gives a failed receipt of the category
   * `configuration`, logged as a failure.
   *
   * @param message The serialized message and its envelope.
   * @param options Optional transport options, including cancellation.
   * @returns The receipt.
   */
  sendRaw(message, options) {
    return this.sendOne(message, options, 'sendRaw', (raw, sendOptions) =>
      isRawTransport(this.wrappedTransport)
        ? this.wrappedTransport.sendRaw(raw, sendOptions)
        : refuseRaw(this.wrappedTransport),
    );
  }

  /**
   * Verifies the wrapped transport, which has nothing to check when it is
   * absent or cannot verify.
   */
  verify(options) {
    return verifyWrapped(this.wrappedTransport, options);
  }

  /**
   * Sends multiple messages while recording each delivery lifecycle.
   *
   * A wrapped transport's `sendMany()` implementation is used directly so
   * provider-specific batching and streaming behavior are preserved.
   * Completion logs are emitted as receipts are consumed.  Stopping iteration
   * early closes the wrapped iterator without draining it, preserving its
   * cancellation behavior.
   *
   * @param messages The messages to send.
   * @param options Optional transport options, including cancellation.
   * @returns An async iterable of unmodified delivery receipts.
   * @throws {DOMException} If the operation is aborted.
   * @throws {Error} If the wrapped transport throws an error.
   */
  async *sendMany(messages, options) {
    options?.signal?.throwIfAborted();

    if (this.wrappedTransport === undefined || this.wrappedTransport === null) {
      for await (const message of messages) {
        yield await this.sendOne(message, options, 'sendMany');
      }
      return;
    }

    const pending = new PendingQueue();
    const batchStartedAt = performance.now();
    let consumedCount = 0;
    let completedCount = 0;
    const observedMessages = this.observeMessages(
      messages,
      pending,
      options,
      () => consumedCount++,
    );

    try {
      const sendOptions = this.withRetryLogging(options, undefined, 'sendMany');
      for await (const receipt of this.wrappedTransport.sendMany(observedMessages, sendOptions)) {
        const current = pending.dequeue();
        completedCount++;
        this.logReceipt(receipt, current, 'sendMany');
        yield receipt;
      }
    } catch (error) {
      this.logBatchThrownError(error, pending, batchStartedAt, consumedCount, completedCount);
      throw error;
    }
  }

  /**
   * Disposes the wrapped transport when it supports explicit resource
   * management.
   */
  async [Symbol.asyncDispose]() {
    await disposeOf(this.wrappedTransport);
  }

  async sendOne(
    message,
    options,
    operation,
    deliver = (sent, sendOptions) => this.wrappedTransport.send(sent, sendOptions),
  ) {
    options?.signal?.throwIfAborted();
    const startedAt = performance.now();
    this.logSending(message, operation);

    try {
      const receipt =
        this.wrappedTransport === undefined || this.wrappedTransport === null
          ? this.createSyntheticReceipt()
          : await deliver(message, this.withRetryLogging(options, message, operation));
      this.logReceipt(receipt, { message, startedAt }, operation);
      return receipt;
    } catch (error) {
      this.logThrownError(error, message, operation, startedAt);
      throw error;
    }
  }
  async *observeMessages(messages, pending, options, onConsume) {
    for await (const message of messages) {
      options?.signal?.throwIfAborted();
      const startedAt = performance.now();
      this.logSending(message, 'sendMany');
      pending.enqueue({ message, startedAt });
      onConsume();
      yield message;
    }
  }

  /**
   * The options passed on to the wrapped transport: its retries are logged,
   * and still reach the caller's `onRetry`.
   */
  withRetryLogging(options, message, operation) {
    const onRetry = options?.onRetry;
    return {
      ...options,
      onRetry: (event) => {
        this.logRetry(event, message, operation);
        onRetry?.(event);
      },
    };
  }

  logRetry(event, message, operation) {
    const errorMessage = describe(event.error);
    const statusCode = event.error?.statusCode;
    this.log(this.config.levels.retrying, 'Retrying message.', {
      ...(message === undefined ? {} : this.getMessageProperties(message)),
      event: 'message.retrying',
      operation,
      transportId: this.id,
      attempt: event.attempt,
      delayMilliseconds: event.delayMilliseconds,
      errorMessage:
        this.config.recordMessage === false
          ? redactMessageRecipient(errorMessage, message)
          : errorMessage,
      ...(statusCode === undefined || statusCode === null ? {} : { statusCode }),
    });
  }

  createSyntheticReceipt() {
    return {
      successful: true,
      messageId: `logger-${generateId('receipt-id', this.config.generateId)}`,
      provider: this.id,
      attempts: 1,
      timestamp: new Date().toISOString(),
    };
  }

  logSending(message, operation) {
    this.log(this.config.levels.sending, this.getMessageText('Sending message.', message), {
      ...this.getMessageProperties(message),
      event: 'message.sending',
      operation,
      transportId: this.id,
    });
  }

  logReceipt(receipt, pendingMessage, operation) {
    const durationMilliseconds =
      pendingMessage === undefined ? undefined : performance.now() - pendingMessage.startedAt;
    const messageProperties =
      pendingMessage === undefined ? {} : this.getMessageProperties(pendingMessage.message);

    if (receipt.successful) {
      const sent =
        this.config.recordMessage === false
          ? redactSuccess(receipt, pendingMessage?.message)
          : receipt;
      return void this.log(
        this.config.levels.sent,
        this.getMessageText('Message sent.', pendingMessage?.message),
        {
          ...messageProperties,
          event: 'message.sent',
          operation,
          transportId: this.id,
          durationMilliseconds,
          messageId: sent.messageId,
          provider: receipt.provider ?? this.id,
          receipt: sent,
        },
      );
    }

    const failure =
      this.config.recordMessage === false
        ? redactFailure(receipt, pendingMessage?.message)
        : receipt;
    this.log(
      this.config.levels.failed,
      this.getMessageText('Failed to send message.', pendingMessage?.message),
      {
        ...messageProperties,
        event: 'message.failed',
        operation,
        transportId: this.id,
        durationMilliseconds,
        errorMessages: failure.errorMessages,
        errors: failure.errors,
        retryable: failure.retryable,
        // The provider may have taken it: to reconcile, not to send again.
        ...(failure.deliveryUnknown === true && { deliveryUnknown: true }),
        ...(typeof failure.deliveryUnknownReason === 'string' && {
          deliveryUnknownReason: failure.deliveryUnknownReason,
        }),
        provider: failure.provider ?? this.id,
        attempts: failure.attempts,
        receipt: failure,
      },
    );
  }

  logThrownError(error, message, operation, startedAt, extraProperties = {}) {
    this.log(
      this.config.levels.failed,
      this.getMessageText(`Failed to send message: ${describe(error)}`, message),
      {
        ...(message === undefined ? {} : this.getMessageProperties(message)),
        ...extraProperties,
        event: 'message.failed',
        operation,
        transportId: this.id,
        durationMilliseconds: performance.now() - startedAt,
        // pino serializes an error under `err` only; under another key an
        // Error comes out as {}.
        err: error,
      },
    );
  }

  logBatchThrownError(error, pending, batchStartedAt, consumedCount, completedCount) {
    const batchProperties = {
      consumedCount,
      completedCount,
      pendingCount: pending.size,
    };
    if (pending.size < 1) {
      return void this.logThrownError(
        error,
        undefined,
        'sendMany',
        batchStartedAt,
        batchProperties,
      );
    }

    for (const pendingMessage of pending) {
      this.logThrownError(
        error,
        pendingMessage.message,
        'sendMany',
        pendingMessage.startedAt,
        batchProperties,
      );
    }
  }

  getMessageProperties(message) {
    if (isRawMessage(message)) {
      return {
        channel: 'email',
        recipientCount: message.envelope.to.length,
        ...(this.config.recordMessage === false ? {} : { envelope: message.envelope }),
      };
    }
    const channel = channelOf(message);
    // A message of a channel has one recipient, which only the message
    // itself names, with recordMessage.
    if (channel !== 'email') {
      return {
        channel,
        recipientCount: 1,
        mediaCount: message.media?.length ?? 0,
        buttonCount: message.buttons?.length ?? 0,
        hasTemplate: message.template !== undefined,
        hasPayload: message.payload !== undefined,
        priority: message.priority,
        ...(this.config.recordMessage === false ? {} : { message }),
      };
    }
    return {
      channel,
      recipientCount: message.recipients.length,
      ccRecipientCount: message.ccRecipients.length,
      bccRecipientCount: message.bccRecipients.length,
      attachmentCount: message.attachments.length,
      priority: message.priority,
      ...(this.config.recordMessage === false ? {} : { message }),
    };
  }

  // LogTape interpolated the {message.subject} and {message.content.*}
  // placeholders of a template; a pino-like logger does not, so the text is
  // built here.
  getMessageText(lifecycleMessage, message) {
    if (
      this.config.recordMessage !== 'inline' ||
      message === undefined ||
      message === null ||
      isRawMessage(message)
    ) {
      return lifecycleMessage;
    }
    if (channelOf(message) !== 'email') {
      return message.text === undefined
        ? lifecycleMessage
        : `${lifecycleMessage}\n\n${message.text}`;
    }

    const content =
      'text' in message.content && message.content.text !== undefined
        ? message.content.text
        : message.content.html;
    return `${lifecycleMessage}\n\nSubject: ${message.subject}\n\n${content}`;
  }

  // The properties first and the message second, as pino takes them.  A
  // logger that throws changes nothing of the send: the message still goes,
  // its receipt still comes back (losing it could have the caller send it
  // again), and the failure becomes a process warning rather than vanishing.
  log(level, message, properties) {
    try {
      this.logger[level](properties, message);
    } catch (error) {
      warnLimited(
        'MAILER_LOGGER_FAILED',
        `The logger of LoggerTransport threw: ${redactRecipients(describe(error))}`,
      );
    }
  }
}

// Unless the message itself is logged, a failure is logged without the
// addresses and numbers its error text names, such as the recipient of an
// SMTP rejection, without the recipient of the message of a channel, which
// may be an id or a token, and without the provider's raw response.
// A receipt of a message of a channel, its id redacted of the recipient it
// may name: a chat of Telegram (`<chat>:<message>`), a space of Google Chat.
// The id of an email names none.
const redactSuccess = (receipt, message) => {
  const channel = message?.channel;
  if (typeof receipt.messageId !== 'string' || channel === undefined || channel === 'email') {
    return receipt;
  }
  return { ...receipt, messageId: redactMessageRecipient(receipt.messageId, message) };
};

const redactFailure = (receipt, message) => {
  const errorMessages = [];
  for (const text of receipt.errorMessages) {
    errorMessages.push(redactMessageRecipient(text, message));
  }
  let errors = receipt.errors;
  if (errors !== undefined && errors !== null) {
    errors = [];
    for (const error of receipt.errors) {
      errors.push({
        ...error,
        message: redactMessageRecipient(error.message, message),
        providerDetails: undefined,
      });
    }
  }
  return { ...receipt, errorMessages, errors };
};

// What LogTape rendered for {error}: an Error as "TypeError: message", any
// other value inspected.
const describe = (value) =>
  value instanceof Error ? `${value.name}: ${value.message}` : inspect(value);

module.exports = { LoggerTransport };
