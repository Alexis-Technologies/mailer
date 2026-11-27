// Ported from upyo v0.7.0 (packages/opentelemetry/src/config.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const { classifyReceiptError } = require('../core/receipt.js');
const { MailerTypeError } = require('../core/errors.js');

// Default configuration values.
const DEFAULT_CONFIG = {
  metrics: {
    enabled: true,
    prefix: 'mailer',
    durationBuckets: [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1.0, 5.0, 10.0],
  },
  tracing: {
    enabled: true,
    samplingRate: 1.0,
    recordSensitiveData: false,
    // None: a span is named by the channel of its message (`email send`).
    spanPrefix: undefined,
  },
};

// Options of upstream that set up exporters and resource attributes, which
// belong to the OpenTelemetry SDK of the application: it builds the providers
// passed in.  They were accepted and never read.
const SDK_OPTIONS = ['auto', 'serviceName', 'serviceVersion'];

// Creates a resolved OpenTelemetry configuration with defaults applied.
const createOpenTelemetryConfig = (config = {}) => {
  for (const option of SDK_OPTIONS) {
    if (config[option] !== undefined) {
      throw new MailerTypeError(
        `${option} is not supported: exporters and resource attributes are set up ` +
          'with the OpenTelemetry SDK of the application, whose providers are passed in.',
        { code: 'ALX_ERR_INVALID_CONFIG' },
      );
    }
  }
  // Sampled counters and histograms undercount by the sampling rate, and a
  // sampled UpDownCounter drifts, so metrics are recorded for every operation
  // and only spans are sampled.
  if (config.metrics?.samplingRate !== undefined) {
    throw new MailerTypeError(
      'metrics.samplingRate is not supported: metrics are recorded for every ' +
        'operation, and only spans are sampled (tracing.samplingRate).',
      { code: 'ALX_ERR_INVALID_CONFIG' },
    );
  }
  const resolvedConfig = {
    tracerProvider: config.tracerProvider,
    meterProvider: config.meterProvider,
    metrics: {
      ...DEFAULT_CONFIG.metrics,
      ...config.metrics,
    },
    tracing: {
      ...DEFAULT_CONFIG.tracing,
      ...config.tracing,
    },
    attributeExtractor: config.attributeExtractor,
    errorClassifier: config.errorClassifier,
    random: config.random,
    logger: config.logger,
  };

  // Validate required providers
  if (resolvedConfig.tracing.enabled && !resolvedConfig.tracerProvider) {
    throw new MailerTypeError(
      'TracerProvider is required when tracing is enabled. ' +
        'Provide tracerProvider in config or use auto-configuration.',
      { code: 'ALX_ERR_INVALID_CONFIG' },
    );
  }

  if (resolvedConfig.metrics.enabled && !resolvedConfig.meterProvider) {
    throw new MailerTypeError(
      'MeterProvider is required when metrics are enabled. ' +
        'Provide meterProvider in config or use auto-configuration.',
      { code: 'ALX_ERR_INVALID_CONFIG' },
    );
  }

  return resolvedConfig;
};

// Default error classifier that categorizes errors into standard types: the
// categories of a `ReceiptError`, from `classifyReceiptError` of the root
// entry, so that a thrown error and a failed receipt are classified alike,
// and `"aborted"` for an `AbortError`, which is a cancellation rather than a
// failure of the transport.
const defaultErrorClassifier = (error) => {
  if (error instanceof Error && error.name === 'AbortError') return 'aborted';
  return classifyReceiptError(error).category;
};

module.exports = { createOpenTelemetryConfig, defaultErrorClassifier };
