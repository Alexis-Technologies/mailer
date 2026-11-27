// Ported from upyo v0.7.0 (packages/opentelemetry/src/opentelemetry-transport.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const { createOpenTelemetryConfig, defaultErrorClassifier } = require('./config.js');
const { MetricsCollector } = require('./metrics.js');
const { TracingCollector } = require('./tracing.js');
const { estimateMessageSize } = require('./message-size.js');
const { disposeOf, refuseUnlessRaw, verifyWrapped } = require('../internal/decorator.js');
const { warnThrown } = require('../internal/callback.js');
const { createLog } = require('../internal/log.js');

// How many error messages of a failed batch its span keeps; the count says how
// many there were in all.
const MAX_RECORDED_ERROR_MESSAGES = 10;

const HTTP_SCHEMES = new Set(['http:', 'https:']);

// A message without a channel is email, as 1.x made them.
const channelOf = (message) => message.channel ?? 'email';

// The channel the messages of a batch share: `undefined` until one is read,
// `null` once two differ.
const sharedChannel = (shared, channel) =>
  shared === undefined || shared === channel ? channel : null;

// Counts a message of a batch in its totals, and gives its channel: an email
// has its recipients and attachments, a message of a channel one recipient
// and its media.
const addToTotals = (totals, message, size) => {
  const channel = channelOf(message);
  totals.count++;
  if (channel === 'email') {
    totals.recipients +=
      message.recipients.length + message.ccRecipients.length + message.bccRecipients.length;
    totals.attachments += message.attachments.length;
  } else {
    totals.recipients++;
    totals.attachments += message.media?.length ?? 0;
  }
  totals.size += size;
  totals.channel = sharedChannel(totals.channel, channel);
  return channel;
};

// Passes the messages of a batch on one at a time, telling `onMessage` of each.
const observeMessages = async function* (messages, onMessage) {
  for await (const message of messages) {
    onMessage(message);
    yield message;
  }
};

/**
 * OpenTelemetry decorator transport that adds observability to any existing transport.
 *
 * This transport wraps another transport implementation to provide automatic
 * OpenTelemetry metrics and tracing without requiring changes to existing code.
 * It follows the decorator pattern, accepting any transport and adding standardized
 * observability features including email delivery metrics, latency histograms,
 * error classification, and distributed tracing support.
 *
 * The transport also supports automatic resource cleanup by implementing
 * AsyncDisposable and properly disposing wrapped transports that support
 * either Disposable or AsyncDisposable interfaces.
 *
 * @example Basic usage with explicit providers
 * ```typescript
 * import { OpenTelemetryTransport } from "@alexify/mailer/otel";
 * import { createSmtpTransport } from "@alexify/mailer/smtp";
 * import { trace, metrics } from "@opentelemetry/api";
 *
 * const baseTransport = createSmtpTransport({
 *   host: "smtp.example.com",
 *   port: 587,
 * });
 *
 * const transport = new OpenTelemetryTransport(baseTransport, {
 *   tracerProvider: trace.getTracerProvider(),
 *   meterProvider: metrics.getMeterProvider(),
 *   tracing: {
 *     enabled: true,
 *     samplingRate: 1.0,
 *     recordSensitiveData: false,
 *   },
 *   metrics: {
 *     enabled: true,
 *   },
 * });
 *
 * // Use the transport normally - it will automatically create spans and metrics
 * await transport.send(message);
 * ```
 *
 * @example With custom error classification and attribute extraction
 * ```typescript
 * const transport = new OpenTelemetryTransport(baseTransport, {
 *   tracerProvider: trace.getTracerProvider(),
 *   meterProvider: metrics.getMeterProvider(),
 *   errorClassifier: (error) => {
 *     if (error.message.includes("spam")) return "spam";
 *     if (error.message.includes("bounce")) return "bounce";
 *     return "unknown";
 *   },
 *   attributeExtractor: (operation, transportName) => ({
 *     "service.environment": process.env.NODE_ENV,
 *     "transport.type": transportName,
 *   }),
 * });
 * ```
 */
class OpenTelemetryTransport {
  id;

  /**
   * The resolved OpenTelemetry configuration.
   */
  config;

  wrappedTransport;
  metricsCollector;
  tracingCollector;
  transportName;
  transportVersion;
  #log;

  /**
   * Creates a new OpenTelemetry transport that wraps an existing transport.
   *
   * @param transport The base transport to wrap with observability.
   * @param config OpenTelemetry configuration options.
   */
  constructor(transport, config = {}) {
    this.wrappedTransport = transport;
    this.id = transport.id;
    this.config = createOpenTelemetryConfig(config);
    this.#log = createLog(this.config.logger, { transport: transport.id, decorator: 'otel' });

    // Extract transport information
    this.transportName = this.extractTransportName(transport);
    this.transportVersion = this.extractTransportVersion(transport);

    // Initialize collectors based on configuration
    if (this.config.metrics.enabled && this.config.meterProvider) {
      this.metricsCollector = new MetricsCollector(this.config.meterProvider, this.config.metrics);
    }

    if (this.config.tracing.enabled && this.config.tracerProvider) {
      this.tracingCollector = new TracingCollector(
        this.config.tracerProvider,
        this.config.tracing,
        this.transportName,
        this.transportVersion,
        this.config.random,
      );
    }
  }

  /**
   * Sends a single message, of email or of a channel, with OpenTelemetry
   * observability.
   *
   * @param message The message to send.
   * @param options Optional transport options including abort signal.
   * @returns A promise that resolves to a receipt indicating success or failure.
   */
  async send(message, options) {
    const startTime = performance.now();
    const channel = channelOf(message);
    // Estimated once, for the span, the metrics and the custom attributes.
    const messageSize = estimateMessageSize(message);

    // Create span if tracing is enabled
    const span = this.watch(() =>
      this.tracingCollector?.createSendSpan(message, this.extractNetworkAttributes(), messageSize),
    );

    // Record metrics start
    this.watch(() => {
      this.metricsCollector?.recordSendStart(this.transportName, channel);
      this.metricsCollector?.recordMessage(message, this.transportName, messageSize);
    });

    return this.observe(
      { startTime, span, messageSize, priority: message.priority, channel },
      (sendOptions) => this.wrappedTransport.send(message, sendOptions),
      options,
    );
  }

  /**
   * Sends serialized MIME through the wrapped transport, in a span of its own
   * (`send_raw`) and in the metrics of a send.  A wrapped transport without
   * `sendRaw()` gives a failed receipt of the category `configuration`.
   *
   * @param message The serialized message and its envelope.
   * @param options Optional transport options including abort signal.
   * @returns The receipt of the wrapped transport.
   */
  async sendRaw(message, options) {
    const refusal = refuseUnlessRaw(this.wrappedTransport, options);
    if (refusal !== undefined) return refusal;
    const startTime = performance.now();
    const messageSize = message?.content instanceof Uint8Array ? message.content.byteLength : 0;
    const span = this.watch(() =>
      this.tracingCollector?.createRawSendSpan(
        message,
        this.extractNetworkAttributes(),
        messageSize,
      ),
    );
    this.watch(() => this.metricsCollector?.recordSendStart(this.transportName, 'email'));
    return this.observe(
      { startTime, span, messageSize, priority: 'normal', channel: 'email' },
      (sendOptions) => this.wrappedTransport.sendRaw(message, sendOptions),
      options,
    );
  }

  /**
   * Verifies the wrapped transport, which has nothing to check when it
   * cannot verify.
   */
  verify(options) {
    return verifyWrapped(this.wrappedTransport, options);
  }

  /**
   * Runs one send in its span and metrics: the custom attributes, the
   * outcome, the error and the end.
   */
  async observe(context, deliver, options) {
    const { span } = context;
    // Apply custom attributes if configured
    if (this.config.attributeExtractor && span) {
      this.watch(() =>
        span.setAttributes(
          this.config.attributeExtractor('send', this.transportName, 1, context.messageSize),
        ),
      );
    }
    let receipt = undefined;
    try {
      // Delegate to wrapped transport
      receipt = await deliver(this.withRetryRecording(options, span, context.channel));
    } catch (error) {
      this.watch(() => this.recordThrown(context, error));
      this.watch(() => this.endSend(context));
      throw error;
    }
    // What the instruments make of the receipt never changes it: a message
    // that went out is not told to the caller as a throw, to be sent again.
    this.watch(() => this.recordReceipt(context, receipt));
    this.watch(() => this.endSend(context));
    return receipt;
  }

  // The end of a send, after its outcome is recorded in the span.
  endSend(context) {
    this.metricsCollector?.recordSendEnd(this.transportName, context.channel);
    context.span?.end();
  }

  // The outcome of a send in its span and metrics, before the span ends.
  recordReceipt(context, receipt) {
    const { startTime, span, priority, channel } = context;
    const duration = (performance.now() - startTime) / 1000; // Convert to seconds
    this.metricsCollector?.recordMessageOutcome(this.transportName, channel, priority, receipt);
    if (receipt.successful) {
      span?.recordSuccess(receipt.messageId);
      this.metricsCollector?.recordAttempt(
        this.transportName,
        'send',
        duration,
        'success',
        undefined,
        channel,
      );
      return;
    }
    const errorCategory = this.classifyReceipt(receipt);
    span?.recordFailure(receipt.errorMessages);
    if (receipt.deliveryUnknown === true) span?.setAttributes(DELIVERY_UNKNOWN);
    this.metricsCollector?.recordAttempt(
      this.transportName,
      'send',
      duration,
      'failure',
      errorCategory,
      channel,
    );
  }

  // What the wrapped transport threw, in the span and metrics of its send.
  recordThrown(context, error) {
    const duration = (performance.now() - context.startTime) / 1000;
    const errorCategory = this.classifyError(error);
    context.span?.recordError(error, errorCategory);
    this.metricsCollector?.recordAttempt(
      this.transportName,
      'send',
      duration,
      'failure',
      errorCategory,
      context.channel,
    );
  }

  /**
   * Runs a step of the instruments: a tracer, a meter, an extractor or a
   * classifier of the application that throws is told, and the send goes on
   * without what it would have recorded.
   */
  watch(step) {
    try {
      return step();
    } catch (error) {
      warnThrown(this.#log, 'The OpenTelemetry instruments of a send', error, 'MAILER_OTEL_FAILED');
      return undefined;
    }
  }

  /**
   * Sends multiple messages with OpenTelemetry observability.  The batch is
   * measured by the channel its messages share, and goes without one when
   * they differ (a router).
   *
   * @param messages An iterable or async iterable of messages to send.
   * @param options Optional transport options including abort signal.
   * @returns An async iterable that yields receipts for each sent message.
   */
  async *sendMany(messages, options) {
    const startTime = performance.now();
    const metrics = this.metricsCollector;
    const transportName = this.transportName;

    // Create batch span if tracing is enabled
    const span = this.watch(() =>
      this.tracingCollector?.createBatchSpan(this.extractNetworkAttributes()),
    );

    // Record batch start
    this.watch(() => metrics?.recordSendStart(transportName));

    // The messages are observed as the wrapped transport reads them rather
    // than collected first, so a batch of any length takes bounded memory.
    // The priority and the channel of each wait in `pending` for the receipt
    // that answers it.
    const totals = { count: 0, recipients: 0, attachments: 0, size: 0, channel: undefined };
    const pending = [];
    let head = 0;
    const observed = observeMessages(messages, (message) => {
      const size = estimateMessageSize(message);
      pending.push({
        priority: message.priority,
        channel: addToTotals(totals, message, size),
        to: message.to,
      });
      this.watch(() => metrics?.recordMessage(message, transportName, size));
    });

    let successCount = 0;
    let failureCount = 0;
    // The first error messages of the failed receipts, and how many in all.
    const errorMessages = [];
    let errorMessageCount = 0;

    try {
      const sendOptions = this.withRetryRecording(options, span);
      for await (const receipt of this.wrappedTransport.sendMany(observed, sendOptions)) {
        // A receipt answers the oldest message still waiting for one.
        const answered = head < pending.length ? pending[head++] : UNANSWERED;
        if (head === pending.length) {
          pending.length = 0;
          head = 0;
        }
        this.watch(() => {
          metrics?.recordMessageOutcome(
            transportName,
            answered.channel,
            answered.priority,
            receipt,
          );
          if (receipt.deliveryUnknown === true) span?.setAttributes(DELIVERY_UNKNOWN);
        });

        if (receipt.successful) {
          successCount++;
        } else {
          failureCount++;
          errorMessageCount = keepErrorMessages(
            errorMessages,
            errorMessageCount,
            receipt,
            span,
            answered,
          );
        }

        yield receipt;
      }
      const counts = { successCount, failureCount, errorMessages, errorMessageCount };
      this.watch(() => this.#recordBatch(span, startTime, counts, totals));
    } catch (error) {
      this.watch(() => {
        const duration = (performance.now() - startTime) / 1000;
        const errorCategory = this.classifyError(error);
        span?.setBatchChannel(totals.channel);
        span?.recordError(error, errorCategory);
        metrics?.recordAttempt(
          transportName,
          'send_batch',
          duration,
          'failure',
          errorCategory,
          totals.channel,
        );
      });
      throw error;
    } finally {
      // Also when the caller stops reading the receipts early.
      this.watch(() => {
        metrics?.recordSendEnd(transportName);
        if (span) this.#endBatchSpan(span, totals);
      });
    }
  }

  // The outcome of a batch the wrapped transport read to its end.
  #recordBatch(span, startTime, counts, totals) {
    const duration = (performance.now() - startTime) / 1000;

    // Record batch completion
    this.metricsCollector?.recordBatch(
      this.transportName,
      duration,
      counts.successCount,
      counts.failureCount,
      totals.channel,
    );

    // Update span based on results
    span?.setBatchChannel(totals.channel);
    if (counts.failureCount === 0) {
      span?.recordSuccess();
    } else if (counts.successCount > 0) {
      span?.addEvent('partial_success', {
        success_count: counts.successCount,
        failure_count: counts.failureCount,
      });
    } else {
      span?.recordFailure(counts.errorMessages, counts.errorMessageCount);
    }
  }

  /**
   * Ends the span of a batch with the totals of the messages it read, and the
   * custom attributes, if configured.
   */
  #endBatchSpan(span, totals) {
    span.setBatchChannel(totals.channel);
    span.recordBatchTotals(totals);
    if (this.config.attributeExtractor) {
      span.setAttributes(
        this.config.attributeExtractor('send_batch', this.transportName, totals.count, totals.size),
      );
    }
    span.end();
  }

  /**
   * Cleanup resources if the wrapped transport supports Disposable or AsyncDisposable.
   */
  async [Symbol.asyncDispose]() {
    await disposeOf(this.wrappedTransport);
  }

  extractTransportName(transport) {
    if (typeof transport.id === 'string' && transport.id !== '') {
      return transport.id;
    }

    // Try to extract from constructor name
    const constructorName = transport.constructor?.name;
    if (constructorName && constructorName !== 'Object') {
      return constructorName.toLowerCase().replace('transport', '');
    }

    // Try to extract from config if available
    if ('config' in transport && transport.config && typeof transport.config === 'object') {
      // Check for common config properties that might indicate transport type
      if ('domain' in transport.config) return 'mailgun';
      if ('apiKey' in transport.config && 'region' in transport.config) {
        return 'sendgrid';
      }
      if ('accessKeyId' in transport.config) return 'ses';
      if ('host' in transport.config) return 'smtp';
    }

    return 'unknown';
  }

  extractTransportVersion(transport) {
    // Try to extract version from config or transport properties
    if ('config' in transport && transport.config && typeof transport.config === 'object') {
      if ('version' in transport.config) {
        return String(transport.config.version);
      }
    }
    return undefined;
  }

  // Told by the transport's name, which its id gives, rather than by the
  // shape of its config: a transport of the application whose config has a
  // host and a port, or a domain, is not SMTP or Mailgun for that.
  extractNetworkAttributes() {
    const transport = this.wrappedTransport;
    if (!('config' in transport) || !transport.config || typeof transport.config !== 'object') {
      return undefined;
    }
    const config = transport.config;
    if (this.transportName === 'smtp') {
      if (!('host' in config) || !('port' in config)) return undefined;
      return {
        'network.protocol.name': 'smtp',
        'server.address': String(config.host),
        'server.port': Number(config.port),
      };
    }
    const url =
      config.baseUrl ||
      config.endpoint ||
      (this.transportName === 'mailgun' &&
        config.domain &&
        `https://api.${config.region === 'eu' ? 'eu.' : ''}mailgun.net`);
    if (!url || typeof url !== 'string') return undefined;
    if (!URL.canParse(url)) return undefined;
    const parsedUrl = new URL(url);
    if (!HTTP_SCHEMES.has(parsedUrl.protocol)) return undefined;
    // The protocol is HTTP whether or not over TLS; the scheme says which.
    return {
      'network.protocol.name': 'http',
      'url.scheme': parsedUrl.protocol.slice(0, -1),
      'server.address': parsedUrl.hostname,
      ...(parsedUrl.port && { 'server.port': Number(parsedUrl.port) }),
    };
  }

  /**
   * The options passed on to the wrapped transport: its retries are recorded
   * on the span and in the metrics, with the channel of the message of a
   * send, and still reach the caller's `onRetry`.
   */
  withRetryRecording(options, span, channel) {
    const metrics = this.metricsCollector;
    if (span === undefined && metrics === undefined) return options;
    const onRetry = options?.onRetry;
    return {
      ...options,
      onRetry: (event) => {
        this.watch(() => {
          const errorType = this.classifyError(event.error);
          span?.recordRetry(event.attempt, errorType);
          metrics?.recordRetry(this.transportName, errorType, channel);
        });
        onRetry?.(event);
      },
    };
  }

  classifyError(error) {
    const classifier = this.config.errorClassifier || defaultErrorClassifier;
    return classifier(error);
  }

  classifyReceipt(receipt) {
    const structuredCategory = receipt.errors?.[0]?.category;
    if (structuredCategory !== undefined && structuredCategory !== null) {
      return structuredCategory;
    }
    return this.classifyErrors(receipt.errorMessages);
  }

  classifyErrors(errorMessages) {
    // Use first error message to determine category
    if (errorMessages.length === 0) return 'unknown';

    // Create a synthetic error for classification
    const syntheticError = new Error(errorMessages[0]);
    return this.classifyError(syntheticError);
  }
}

// What a receipt the batch has no message for is recorded with.
const UNANSWERED = { priority: 'unknown', channel: undefined };

// A failure the provider may have taken: the message is to be reconciled
// from its events, not sent again.
const DELIVERY_UNKNOWN = { 'mailer.delivery_unknown': true };

// Keeps the messages of a failed receipt while fewer than the bound are kept,
// each redacted of the recipient of the message it answers, as the span of a
// send is of its own, and counts all of them.
const keepErrorMessages = (kept, count, receipt, span, answered) => {
  let total = count;
  for (const errorMessage of receipt.errorMessages) {
    if (total++ >= MAX_RECORDED_ERROR_MESSAGES) continue;
    kept.push(
      span?.attributeExtractor === undefined
        ? errorMessage
        : span.attributeExtractor.describeError(errorMessage, { to: answered.to }),
    );
  }
  return total;
};

module.exports = { OpenTelemetryTransport };
