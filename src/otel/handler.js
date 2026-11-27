// Not ported: OpenTelemetry for the worker of a queue, as a handler around
// any handler: a span per run of a job, linked to the trace of the producer
// that enqueued it, and the metrics of the queue (runs by outcome, the time a
// job waited, how long a run took, the runs again of jobs whose worker died).
// The providers are passed in, and @opentelemetry/api is never required.

const metadata = require('../version.js');
const { channelOfJob: channelOf } = require('../internal/job-channel.js');
const { checkOptionalFunction } = require('../internal/options.js');
const { codeAttribute } = require('./metrics.js');
const { MailerTypeError } = require('../core/errors.js');
const { warnThrown } = require('../internal/callback.js');
const { createLog } = require('../internal/log.js');

// SpanKind.CONSUMER and the SpanStatusCode values of the OpenTelemetry API.
const CONSUMER = 4;
const STATUS_OK = 1;
const STATUS_ERROR = 2;
// A W3C traceparent: version, trace id, parent id and flags.
const TRACEPARENT = /^([0-9a-f]{2})-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/;

/**
 * The span context of a W3C traceparent, as a link takes it, or nothing.
 *
 * @param traceparent The text, from the job's `trace`.
 * @returns `{ traceId, spanId, traceFlags, isRemote }`, or `undefined`.
 * @internal
 */
const spanContextOf = (traceparent) => {
  if (typeof traceparent !== 'string') return undefined;
  const parts = TRACEPARENT.exec(traceparent);
  if (parts === null || parts[1] === 'ff') return undefined;
  if (/^0+$/.test(parts[2]) || /^0+$/.test(parts[3])) return undefined;
  return {
    traceId: parts[2],
    spanId: parts[3],
    traceFlags: Number.parseInt(parts[4], 16),
    isRemote: true,
  };
};

const checkOptions = (handler, options) => {
  if (typeof handler !== 'function') {
    throw new MailerTypeError('instrumentHandler needs a handler.', {
      code: 'ALX_ERR_INVALID_ARGUMENT',
    });
  }
  const tracing = options.tracing ?? true;
  const metrics = options.metrics ?? true;
  if (tracing && typeof options.tracerProvider?.getTracer !== 'function') {
    throw new MailerTypeError('instrumentHandler needs a tracerProvider while tracing is on.', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  if (metrics && typeof options.meterProvider?.getMeter !== 'function') {
    throw new MailerTypeError('instrumentHandler needs a meterProvider while metrics are on.', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  if (options.withSpan !== undefined && typeof options.withSpan !== 'function') {
    throw new MailerTypeError('withSpan must be a function.', { code: 'ALX_ERR_INVALID_CONFIG' });
  }
  return { tracing, metrics };
};

const instrumentsOf = (meterProvider) => {
  const meter = meterProvider.getMeter(metadata.name, metadata.version);
  return {
    jobs: meter.createCounter('mailer.queue.jobs', {
      unit: '{job}',
      description: 'The runs of jobs, by outcome, code and channel.',
    }),
    // Durations in seconds, as the semantic conventions and ./otel's own
    // mailer.message.duration have them.
    lag: meter.createHistogram('mailer.queue.lag', {
      unit: 's',
      description: 'How long a job waited from its enqueue to the start of a run.',
    }),
    duration: meter.createHistogram('mailer.queue.job.duration', {
      unit: 's',
      description: 'How long a run of a job took.',
    }),
    redeliveries: meter.createCounter('mailer.queue.redeliveries', {
      unit: '{run}',
      description: 'The runs again of jobs whose run before did not settle.',
    }),
  };
};

const startSpan = (tracer, job, of) => {
  const link = spanContextOf(job?.data?.trace);
  return tracer?.startSpan('mailer.queue.process', {
    kind: CONSUMER,
    attributes: {
      'messaging.system': 'mailer',
      'messaging.operation.type': 'process',
      'messaging.operation.name': 'process',
      'messaging.message.id': job.id,
      'mailer.job.attempt': job.attempt,
      'mailer.job.redelivered': job.redelivered === true,
      ...of,
    },
    links: link === undefined ? [] : [{ context: link }],
  });
};

// Named as the attributes of the span, as those of a transport are
// namespaced.
const recordOutcome = (span, instruments, outcome, of, durationSeconds) => {
  const attributes = { 'mailer.job.outcome': outcome?.type ?? 'none', ...of };
  if (typeof outcome?.code === 'string') {
    attributes['mailer.job.code'] = codeAttribute(outcome.code);
  }
  instruments?.jobs.add(1, attributes);
  instruments?.duration.record(durationSeconds, attributes);
  if (span === undefined) return;
  span.setAttributes({
    'mailer.job.outcome': attributes['mailer.job.outcome'],
    'mailer.job.code': attributes['mailer.job.code'] ?? '',
  });
  span.setStatus(
    outcome?.type === 'fail'
      ? { code: STATUS_ERROR, message: attributes['mailer.job.code'] }
      : { code: STATUS_OK },
  );
  span.end();
};

/**
 * Wraps a queue handler, such as `createJobHandler()`, with OpenTelemetry:
 * a span `mailer.queue.process` per run, linked to the producer's trace (the
 * `traceparent` the queue's `traceContext` wrote as the job's `trace`),
 * and the metrics `mailer.queue.jobs` (by `outcome` and `code`),
 * `mailer.queue.lag`, `mailer.queue.job.duration` and
 * `mailer.queue.redeliveries`, each with the `mailer.channel` of the job
 * (`email` for an email job, the name of a sealed job of a channel).
 *
 * @param handler The handler.
 * @param options `tracerProvider`, `meterProvider`; `tracing` and `metrics`
 * (true) to turn either off; `withSpan(span, run)`, which runs the handler
 * with the span active, so that the spans of the transport are its children
 * (`(span, run) => context.with(trace.setSpan(context.active(), span), run)`);
 * `now`.
 * @returns The handler, instrumented.
 * @throws {MailerTypeError} `ALX_ERR_INVALID_ARGUMENT` if the handler is not a
 * function, `ALX_ERR_INVALID_CONFIG` if an option is invalid.
 */
const instrumentHandler = (handler, options = {}) => {
  const { tracing, metrics } = checkOptions(handler, options);
  const tracer = tracing
    ? options.tracerProvider.getTracer(metadata.name, metadata.version)
    : undefined;
  const instruments = metrics ? instrumentsOf(options.meterProvider) : undefined;
  const now = checkOptionalFunction(options.now, 'now') ?? Date.now;
  const log = createLog(options.logger, { component: 'queue', instrument: 'otel' });
  // The instruments watch a run: one that throws is told, and the outcome of
  // the run is the handler's, never a throw the driver would retry.
  const watch = (step) => {
    try {
      return step();
    } catch (error) {
      warnThrown(log, 'The OpenTelemetry instruments of a run', error, 'MAILER_OTEL_FAILED');
      return undefined;
    }
  };
  return async (job, signal) => {
    const started = now();
    const channel = channelOf(job);
    const of = channel === undefined ? {} : { 'mailer.channel': channel };
    const span = watch(() => startSpan(tracer, job, of));
    watch(() => {
      if (job.redelivered) instruments?.redeliveries.add(1, of);
      if (typeof job.enqueuedAt === 'number') {
        instruments?.lag.record((started - job.enqueuedAt) / 1000, of);
      }
    });
    let outcome = undefined;
    try {
      outcome =
        span !== undefined && options.withSpan !== undefined
          ? await options.withSpan(span, () => handler(job, signal))
          : await handler(job, signal);
    } catch (error) {
      watch(() => {
        instruments?.jobs.add(1, { 'mailer.job.outcome': 'thrown', ...of });
        span?.setStatus({ code: STATUS_ERROR, message: 'The handler threw.' });
        span?.end();
      });
      throw error;
    }
    watch(() => recordOutcome(span, instruments, outcome, of, (now() - started) / 1000));
    return outcome;
  };
};

module.exports = { instrumentHandler, spanContextOf };
