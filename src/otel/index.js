// Ported from upyo v0.7.0 (packages/opentelemetry/src/index.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const { OpenTelemetryTransport } = require('./opentelemetry-transport.js');
const { instrumentHandler } = require('./handler.js');
const { defaultErrorClassifier } = require('./config.js');

// Creates an OpenTelemetry transport for email operations with comprehensive
// observability features.
//
// This function wraps an existing email transport with OpenTelemetry tracing
// and metrics collection, providing automatic instrumentation for email sending
// operations. It supports both single message and batch operations with
// configurable sampling, error classification, and attribute extraction.
// The `tracerProvider` and `meterProvider` are passed in, from the
// application's OpenTelemetry setup: this package does not require
// `@opentelemetry/api`, so there is no fallback to its global providers.
// Exporters and resource attributes, such as the service name, belong to that
// setup too, so the `auto`, `serviceName` and `serviceVersion` options of
// upstream are refused.
const createOpenTelemetryTransport = (baseTransport, config = {}) => {
  return new OpenTelemetryTransport(baseTransport, config);
};

// Creates a custom email attribute extractor function for OpenTelemetry
// spans and metrics.
//
// This function creates a reusable attribute extractor that can be used to
// generate consistent attributes for OpenTelemetry traces and metrics across
// different email operations.  It supports both basic transport information
// and custom attribute generation based on operation context.
const createEmailAttributeExtractor = (_transportName, options = {}) => {
  return (operation, transport, messageCount, totalSize) => {
    // Use the EmailAttributeExtractor for base attributes
    const baseAttributes = {
      'mailer.operation.name': operation === 'send' ? 'email.send' : 'email.send_batch',
      'mailer.operation.type': 'email',
      'mailer.transport.name': transport,
    };

    // Add transport version if available
    if (options.transportVersion) {
      baseAttributes['mailer.transport.version'] = options.transportVersion;
    }

    // Add batch-specific attributes for batch operations
    if (operation === 'send_batch') {
      baseAttributes['mailer.batch.size'] = messageCount;
      if (totalSize !== undefined) {
        baseAttributes['mailer.email.batch.total_size'] = totalSize;
      }
    }

    const customAttributes =
      options.customAttributes?.(operation, transport, messageCount, totalSize) || {};

    return {
      ...baseAttributes,
      ...customAttributes,
    };
  };
};

// Creates a custom error classifier function for categorizing email sending
// errors.
//
// This function creates an error classifier that categorizes errors into
// meaningful groups for better observability and alerting.  It supports custom
// regex patterns for domain-specific error classification while falling back
// to the default classifier for common error types.  The classifier is used to
// tag metrics and traces with error categories, enabling better
// monitoring and debugging of email delivery issues.
const createErrorClassifier = (options = {}) => {
  const { patterns = {}, fallback = 'unknown' } = options;

  return (error) => {
    if (error instanceof Error) {
      const message = error.message.toLowerCase();

      // Check custom patterns first
      const categories = Object.keys(patterns);
      for (let i = 0; i < categories.length; i++) {
        if (patterns[categories[i]].test(message)) {
          return categories[i];
        }
      }
    }

    // Fall back to default classifier
    const defaultCategory = defaultErrorClassifier(error);
    return defaultCategory === 'unknown' ? fallback : defaultCategory;
  };
};

module.exports = {
  OpenTelemetryTransport,
  instrumentHandler,
  defaultErrorClassifier,
  createOpenTelemetryTransport,
  createEmailAttributeExtractor,
  createErrorClassifier,
};
