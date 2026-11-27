// Not ported: the worker of a queue, as one handler any driver runs:
// it reads a job, renders its template (or takes its content), resolves its
// attachments, builds the message, sends it through the transport the
// application composed, and makes of the receipt what the queue does next,
// telling the audit sink each state on the way.

const { createHmac } = require('node:crypto');
const { classifyReceiptError } = require('../core/receipt.js');
const { renderFields } = require('../render/renderer.js');
const { warnThrown } = require('../internal/callback.js');
const { messageOf } = require('../internal/decorator.js');
const { isDeliveryUnknown } = require('../internal/delivery-unknown.js');
const { fingerprintOf } = require('../internal/fingerprint.js');
const { redactMessageRecipient } = require('../internal/channel/recipient.js');
const { createLog } = require('../internal/log.js');
const { checkOptionalFunction, checkPositiveInteger } = require('../internal/options.js');
const { checkNonNegativeInteger } = require('../internal/queue-options.js');
const { isCallerAbort } = require('../internal/sleep.js');
const { isProgrammerError, receiptOfThrown } = require('../internal/thrown.js');
const { toUuid } = require('../internal/uuid.js');
const { expiredStateOf, outcomeOfFailure, reasonOf } = require('./outcome.js');
const { checkCodec, openJob } = require('./envelope.js');
const { parseJob } = require('./parse.js');
const { keyringOf } = require('./signing.js');
const { bytesOf } = require('./stored.js');
const { strategyOfData } = require('./strategies.js');
const { MailerTypeError } = require('../core/errors.js');
const { channels, publish } = require('../internal/diagnostics.js');

const DEFAULT_BACKOFF = Object.freeze({
  baseDelayMilliseconds: 30_000,
  maxDelayMilliseconds: 3_600_000,
  factor: 2,
});
const DEFAULT_OPERATOR_DELAY_MS = 5 * 60_000;
// The runs of a job that may end without settling (its worker killed, its
// event loop blocked) before the job is given up.
const DEFAULT_MAX_REDELIVERIES = 3;
// The errors of a template that fails again the same way.
const TEMPLATE_CODES = new Set(['ALX_ERR_TEMPLATE_NOT_FOUND', 'ALX_ERR_TEMPLATE_RENDER']);
// The jobs this worker cannot read yet, written by a later version or sealed
// for a codec it lacks: they are given back, their attempts not spent, for a
// worker that can, as during a rolling deploy.
const LATER_CODES = new Set(['queue.unsupported_version', 'queue.codec_missing']);
// How long such a job waits for its worker before it is given up: a week,
// the time a failed job is kept.
const MAX_WAIT_FOR_WORKER_MS = 7 * 24 * 60 * 60 * 1000;
// The key of the hash of a message of a channel, derived from the key that
// signs, so that it serves no other use of that key.
const messageHashKeyOf = (keyring) =>
  keyring === undefined
    ? undefined
    : createHmac('sha256', keyring.keys.get(keyring.signer))
        .update('mailer: the hash of a message of a channel')
        .digest();

// The hash of what a message says, told with `rendered`. That of a message of
// a channel is keyed, and left out without a signing key: a SHA-256 of a code
// of six digits to a number one knows is found in a million guesses. An email
// keeps the SHA-256 of 1.2.
const messageHashOf = (config, message) => {
  const fingerprint = fingerprintOf(message);
  if (typeof message.channel !== 'string' || message.channel === 'email') {
    return { messageHash: fingerprint };
  }
  if (config.messageHashKey === undefined) return {};
  return {
    messageHash: createHmac('sha256', config.messageHashKey).update(fingerprint).digest('hex'),
  };
};

const checkBackoff = (given) => {
  const backoff = { ...DEFAULT_BACKOFF, ...given };
  for (const name of ['baseDelayMilliseconds', 'maxDelayMilliseconds']) {
    if (!Number.isFinite(backoff[name]) || backoff[name] < 0) {
      throw new MailerTypeError(`backoff.${name} must be a number of milliseconds.`, {
        code: 'ALX_ERR_INVALID_CONFIG',
      });
    }
  }
  if (!Number.isFinite(backoff.factor) || backoff.factor < 1) {
    throw new MailerTypeError('backoff.factor must be at least 1.', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  return backoff;
};

const createHandlerConfig = (options = {}) => {
  const { transport, renderer, audit } = options;
  if (typeof transport?.send !== 'function') {
    throw new MailerTypeError('A worker needs a transport.', { code: 'ALX_ERR_INVALID_CONFIG' });
  }
  if (renderer !== undefined && typeof renderer?.render !== 'function') {
    throw new MailerTypeError('The renderer of a worker must have render().', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  if (audit !== undefined && typeof audit?.append !== 'function') {
    throw new MailerTypeError('The audit sink of a worker must have append().', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  const rateLimitScope = options.rateLimitScope ?? 'job';
  if (rateLimitScope !== 'job' && rateLimitScope !== 'queue' && rateLimitScope !== 'tenant') {
    throw new MailerTypeError("rateLimitScope must be 'job', 'queue' or 'tenant'.", {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  if (options.auditStrict !== undefined && typeof options.auditStrict !== 'boolean') {
    throw new MailerTypeError('auditStrict must be a boolean.', { code: 'ALX_ERR_INVALID_CONFIG' });
  }
  const redelivered = options.redelivered ?? 'send';
  if (redelivered !== 'send' && redelivered !== 'delivery_unknown') {
    throw new MailerTypeError("redelivered must be 'send' or 'delivery_unknown'.", {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  // Checked now, so that a bad key fails the worker, not each job.
  const keyring = keyringOf(options.signingKeys);
  return {
    messageHashKey: messageHashKeyOf(keyring),
    transport,
    renderer,
    audit,
    auditStrict: options.auditStrict ?? false,
    signingKeys: options.signingKeys,
    codec: checkCodec(options.codec),
    resolveAttachment: checkOptionalFunction(options.resolveAttachment, 'resolveAttachment'),
    checkJob: checkOptionalFunction(options.checkJob, 'checkJob'),
    classify: checkOptionalFunction(options.classify, 'classify'),
    backoff: checkBackoff(options.backoff),
    operatorDelayMilliseconds: checkPositiveInteger(
      options.operatorDelayMilliseconds ?? DEFAULT_OPERATOR_DELAY_MS,
      'operatorDelayMilliseconds',
    ),
    rateLimitScope,
    redelivered,
    maxRedeliveries: checkNonNegativeInteger(
      options.maxRedeliveries ?? DEFAULT_MAX_REDELIVERIES,
      'maxRedeliveries',
    ),
    random: checkOptionalFunction(options.random, 'random') ?? Math.random,
    now: checkOptionalFunction(options.now, 'now') ?? Date.now,
    log: createLog(options.logger, { component: 'queue' }),
  };
};

const failureError = (category, code, message) => ({ category, code, message, retryable: false });

// The fields every audit event of a run shares.
const baseAuditOf = (job, data, strategy) => {
  const base = {
    source: 'worker',
    correlationId: data.correlationId,
    jobId: job.id,
    payloadHash: data.hash,
    ...strategy.describe(data),
    priority: data.priority,
  };
  if (data.tenantId !== undefined) base.tenantId = data.tenantId;
  if (data.kind === 'template') base.template = data.template;
  if (Array.isArray(data.tags) && data.tags.length > 0) base.tags = data.tags;
  if (job.redelivered) base.redelivered = true;
  return base;
};

// The id of the audit event of a state of a run: the same however often it
// is told, so that a run again of an attempt can ask whether it was told.
const eventIdOf = (job, attempt, state) => toUuid(`${job.id}\u0000${attempt}\u0000${state}`);

// Tells the audit sink a state.  A sink that fails is a warning; with
// `auditStrict`, before the message is submitted, it makes the job retried,
// as an attempt is not made unrecorded.
const emit = async (run, state, extra = {}, attempt = run.job.attempt) => {
  const { config, job } = run;
  if (config.audit === undefined) return undefined;
  const event = {
    id: eventIdOf(job, attempt, state),
    state,
    at: new Date(config.now()).toISOString(),
    ...run.base,
    attempt,
    ...extra,
  };
  try {
    await config.audit.append(event);
    return undefined;
  } catch (error) {
    config.log.write(
      'warn',
      () => ({ jobId: job.id, state, code: 'MAILER_AUDIT_FAILED' }),
      'queue.audit.failed',
    );
    // The record above tells the logger; a process warning, the rest.
    if (!config.log.hasLogger) {
      warnThrown(config.log, 'The audit sink of the queue', error, 'MAILER_AUDIT_FAILED');
    }
    if (!config.auditStrict || (state !== 'rendered' && state !== 'submitted')) return undefined;
    return {
      type: 'retry',
      delayMilliseconds: config.operatorDelayMilliseconds,
      code: 'audit.failed',
      reason: reasonOf(messageOf(error)),
    };
  }
};

// The channel of a job, for its logs: `email` for an email job.
const channelOfRun = (run) => (typeof run.data.channel === 'string' ? run.data.channel : 'email');

const logFailed = (run, code, reason, state) => {
  run.config.log.write(
    'error',
    () => ({
      jobId: run.job.id,
      attempt: run.job.attempt,
      channel: channelOfRun(run),
      correlationId: run.data.correlationId,
      code,
      state,
      reason,
      durationMs: run.config.now() - run.started,
    }),
    'queue.job.failed',
  );
};

// Fails a job for good, its state `failed` or `delivery_unknown`.
const fail = async (run, code, reason, options = {}) => {
  const state = options.state ?? 'failed';
  // Redacted of the recipient as the job names it, a chat id or a number
  // without its +, as the reasons of a receipt are.
  const message = reasonOf(reason, run.data);
  await emit(run, state, {
    error: options.error ?? failureError(options.category ?? 'validation', code, message),
  });
  logFailed(run, code, message, state);
  return { type: 'fail', code, reason: message };
};

const release = (run, why) => {
  run.config.log.write(
    'warn',
    () => ({ jobId: run.job.id, attempt: run.job.attempt, channel: channelOfRun(run), why }),
    'queue.job.released',
  );
  return { type: 'release' };
};

// What the queue does with a failed receipt, told to the sink and the log.
const settleFailure = async (run, receipt, code) => {
  const { config, job, data } = run;
  const expiresAt = data.expiresAt === undefined ? undefined : Date.parse(data.expiresAt);
  const decided = outcomeOfFailure(receipt, job, {
    ...config,
    expiresAt,
    tenantId: data.tenantId,
    message: data,
  });
  let { outcome } = decided;
  const generic = outcome.code === 'queue.attempts_exhausted' || outcome.code === 'queue.expired';
  if (code !== undefined && !generic) outcome = { ...outcome, code };
  if (outcome.type === 'retry') {
    const retryAt = new Date(config.now() + outcome.delayMilliseconds).toISOString();
    await emit(run, 'queued', { error: decided.error, retryAt }, job.attempt + 1);
    config.log.write(
      'warn',
      () => ({
        jobId: job.id,
        attempt: job.attempt,
        maxAttempts: job.maxAttempts,
        channel: channelOfRun(run),
        code: outcome.code,
        delayMilliseconds: outcome.delayMilliseconds,
        scope: outcome.scope,
        durationMs: config.now() - run.started,
      }),
      'queue.job.retrying',
    );
    return outcome;
  }
  await emit(run, decided.state, { error: decided.error });
  logFailed(run, outcome.code, outcome.reason, decided.state);
  return outcome;
};

// A failure thrown by the application's code (a resolver, a renderer's
// loader): a bug fails the job, anything else is classified as a send's is.
const settleThrown = (run, error, code) => {
  // What says it may pass is retried before any rule that fails it: a render
  // that timed out, a loader out of reach.
  const failsAgain =
    isProgrammerError(error) || error?.retryable === false || TEMPLATE_CODES.has(error?.code);
  if (error?.retryable !== true && failsAgain) {
    const category = classifyReceiptError(error).category;
    return fail(run, code, messageOf(error), {
      error: failureError(
        category === 'unknown' ? 'validation' : category,
        code,
        reasonOf(messageOf(error)),
      ),
    });
  }
  const receipt = receiptOfThrown(error, 'queue');
  if (error?.retryable === true && receipt.retryable !== true) {
    return settleFailure(run, { ...receipt, retryable: true }, code);
  }
  return settleFailure(run, receipt, code);
};

// A template that fails to render tells what a helper or filter threw, an excerpt of
// its source, or a value of the context: none of that goes into the store of
// the queue or the audit, only which template failed and where, the full
// text to the log at debug.
const templateFailureOf = (run, error) => {
  // A template not found names only templates.
  if (error?.code !== 'ALX_ERR_TEMPLATE_RENDER') return error;
  run.config.log.write(
    'debug',
    () => ({ jobId: run.job.id, code: error.code, reason: reasonOf(messageOf(error)) }),
    'queue.render.failed',
  );
  const where = error.phase === undefined ? '' : ` (${error.phase})`;
  const engine = error.engine === undefined ? '' : ` with ${error.engine}`;
  return Object.assign(
    new Error(
      `The template ${JSON.stringify(error.template ?? run.data.template)} failed${where}${engine}.`,
    ),
    { code: error.code, retryable: error.retryable, name: error.name },
  );
};

const renderStep = async (run) => {
  const { config, data, strategy } = run;
  if (data.kind === 'content') return { fields: strategy.contentOf(data) };
  if (config.renderer === undefined) {
    return {
      outcome: await fail(run, 'render.no_renderer', 'The worker has no renderer for a template.', {
        category: 'configuration',
      }),
    };
  }
  let fields = null;
  try {
    fields = await renderFields(config.renderer, {
      template: data.template,
      context: data.context,
      locale: data.locale,
      tenantId: data.tenantId,
      // A worker that stops stops its render; a renderer may hear it.
      signal: run.signal,
    });
  } catch (error) {
    if (run.signal.aborted) return { outcome: release(run, 'aborted while rendering') };
    return { outcome: await settleThrown(run, templateFailureOf(run, error), 'render.failed') };
  }
  const rendered = strategy.renderedOf(data, fields);
  if (rendered.failure !== undefined) {
    return { outcome: await fail(run, rendered.failure.code, rendered.failure.reason) };
  }
  return rendered;
};

// The attachments of an email, or the media of a message of a channel: kept
// in the job, resolved from their reference, or as they are (a URL).
const partsStep = async (run) => {
  const { config, data, signal, strategy } = run;
  const parts = [];
  for (const stored of strategy.partsOf(data) ?? []) {
    const fields = strategy.partFieldsOf(stored);
    if (stored.data !== undefined) {
      parts.push({ ...fields, content: bytesOf(stored.data) });
      continue;
    }
    if (stored.ref === undefined) {
      parts.push(fields);
      continue;
    }
    if (config.resolveAttachment === undefined) {
      const reason = `The worker has no resolveAttachment for ${strategy.describePart(fields)}.`;
      return {
        outcome: await fail(run, 'queue.attachment_unresolved', reason, {
          category: 'configuration',
        }),
      };
    }
    let resolved = undefined;
    try {
      resolved = await config.resolveAttachment(stored.ref, {
        job: data,
        [strategy.part]: fields,
        signal,
      });
    } catch (error) {
      if (signal.aborted) return { outcome: release(run, 'aborted while resolving an attachment') };
      return { outcome: await settleThrown(run, error, 'queue.attachment_failed') };
    }
    const part = strategy.resolvedOf(fields, resolved);
    if (part === undefined) {
      const reason = `resolveAttachment gave no content for ${strategy.describePart(fields)}.`;
      return { outcome: await fail(run, 'queue.attachment_failed', reason) };
    }
    parts.push(part);
  }
  return { parts };
};

// The id a provider gave a message of a channel, as a log keeps it: redacted
// of the recipient it may name (a chat of Telegram, a space of Google Chat).
const logIdOf = (id, message) =>
  typeof id === 'string' && typeof message.channel === 'string' && message.channel !== 'email'
    ? redactMessageRecipient(id, message)
    : id;

const sendStep = async (run, message) => {
  const { config, job, signal } = run;
  let receipt = undefined;
  try {
    receipt = await config.transport.send(message, { signal });
  } catch (error) {
    if (signal.aborted || isCallerAbort(error, signal)) {
      return fail(run, 'queue.aborted', 'The worker stopped while the message was sent.', {
        state: 'delivery_unknown',
        category: 'unknown',
      });
    }
    if (isDeliveryUnknown(error)) {
      return fail(run, 'delivery_unknown', messageOf(error), {
        state: 'delivery_unknown',
        category: 'unknown',
      });
    }
    if (isProgrammerError(error)) {
      config.log.write(
        'error',
        () => ({ jobId: job.id, stack: error.stack }),
        'queue.worker.error',
      );
      return fail(run, 'queue.thrown', messageOf(error), { category: 'unknown' });
    }
    receipt = receiptOfThrown(error, config.transport.id);
  }
  if (receipt?.successful === true) {
    const result = {
      provider: receipt.provider ?? config.transport.id,
      providerMessageId: receipt.messageId,
    };
    // The parts of an SMS the provider counted, by which its cost per tenant
    // is told.
    if (Number.isInteger(receipt.segments)) result.segments = receipt.segments;
    await emit(run, 'accepted', result);
    // A channel that reports no delivery (a work chat, a push) stops at sent.
    if (receipt.state === 'sent') await emit(run, 'sent', result);
    config.log.write(
      'info',
      () => ({
        jobId: job.id,
        attempt: job.attempt,
        channel: channelOfRun(run),
        ...result,
        // The audit keeps the id, by which the events of the provider find
        // it; a log keeps none of the recipient it may name.
        providerMessageId: logIdOf(result.providerMessageId, message),
        ...(typeof receipt.state === 'string' && { state: receipt.state }),
        durationMs: config.now() - run.started,
      }),
      'queue.job.completed',
    );
    return { type: 'ack', result };
  }
  if (receipt?.successful !== false) {
    return fail(run, 'queue.invalid_receipt', 'The transport gave no receipt.');
  }
  return settleFailure(run, receipt);
};

// A run again of an attempt whose run before may have sent the message: of
// unknown delivery, rather than sent blindly again, by a transport with no
// idempotency key (SES, SMTP). A sink that tells whether that run submitted
// lets one that died before it be sent; without one, it is not sent.
const sentBefore = async (run) => {
  const { audit } = run.config;
  if (typeof audit?.has === 'function') {
    let submitted = undefined;
    try {
      submitted = await audit.has(eventIdOf(run.job, run.job.attempt, 'submitted'));
    } catch (error) {
      // A sink that cannot tell is taken to say it was submitted: the job is
      // not sent blindly again, and the failure is told.
      warnThrown(run.config.log, 'The has() of the audit sink', error, 'MAILER_AUDIT_FAILED');
      submitted = true;
    }
    if (!submitted) return undefined;
  }
  return fail(run, 'queue.redelivered', 'A run before of this attempt may have sent it.', {
    state: 'delivery_unknown',
    category: 'unknown',
  });
};

const isExpired = (run) =>
  run.data.expiresAt !== undefined && run.config.now() > Date.parse(run.data.expiresAt);

const attempt = async (run) => {
  const { config, data, job, signal } = run;
  // A job whose runs keep ending unsettled kills its worker or blocks it: it
  // is given up before it renders, of unknown delivery, as one of those runs
  // may have sent it.
  if ((job.redeliveries ?? 0) > config.maxRedeliveries) {
    return fail(
      run,
      'queue.redelivery_exhausted',
      `${job.redeliveries} runs of the job ended unsettled, more than ${config.maxRedeliveries}.`,
      { state: 'delivery_unknown', category: 'unknown' },
    );
  }
  if (job.redelivered && config.redelivered === 'delivery_unknown') {
    const unknown = await sentBefore(run);
    if (unknown !== undefined) return unknown;
  }
  if (config.checkJob !== undefined) {
    try {
      await config.checkJob(data, job);
    } catch (error) {
      return fail(run, 'queue.refused', messageOf(error));
    }
  }
  if (isExpired(run)) {
    return fail(run, 'queue.expired', 'The job expired before it was sent.', {
      state: expiredStateOf(run.data),
    });
  }
  if (signal.aborted) return release(run, 'aborted before rendering');
  const rendered = await renderStep(run);
  if (rendered.outcome !== undefined) return rendered.outcome;
  const resolved = await partsStep(run);
  if (resolved.outcome !== undefined) return resolved.outcome;
  let message = null;
  try {
    message = run.strategy.build(data, rendered.fields, resolved.parts, job);
  } catch (error) {
    return fail(run, 'queue.invalid_message', messageOf(error));
  }
  const stopped = await emit(run, 'rendered', messageHashOf(run.config, message));
  if (stopped !== undefined) return stopped;
  if (signal.aborted) return release(run, 'aborted before the send');
  const unrecorded = await emit(run, 'submitted');
  if (unrecorded !== undefined) return unrecorded;
  return sendStep(run, message);
};

// Whether a job waiting for a worker that can read it has waited enough: past
// its `expiresAt`, when that can be read, or a week after it was enqueued.
const isOverdue = (config, job) => {
  const now = config.now();
  const expiresAt = typeof job.data?.expiresAt === 'string' ? Date.parse(job.data.expiresAt) : NaN;
  if (Number.isFinite(expiresAt) && now > expiresAt) return true;
  return job.enqueuedAt !== undefined && now - job.enqueuedAt > MAX_WAIT_FOR_WORKER_MS;
};

// What the queue does with a job this worker cannot read.
const unreadOutcome = (config, job, error) => {
  const code = error?.code ?? 'queue.invalid_job';
  const reason = reasonOf(messageOf(error));
  if (LATER_CODES.has(code) && !isOverdue(config, job)) {
    config.log.write(
      'warn',
      () => ({ jobId: job.id, attempt: job.attempt, code }),
      'queue.job.released',
    );
    return { type: 'release', delayMilliseconds: config.operatorDelayMilliseconds };
  }
  // A codec that fails may be an outage of its key: retried, its attempts
  // spent, unless it says the failure is for good (a ciphertext that does not
  // authenticate).
  const retryable =
    code === 'queue.codec_failed' &&
    error.cause?.retryable !== false &&
    job.attempt < job.maxAttempts;
  config.log.write(
    retryable ? 'warn' : 'error',
    () => ({ jobId: job.id, attempt: job.attempt, code }),
    retryable ? 'queue.job.retrying' : 'queue.job.failed',
  );
  if (retryable) {
    return { type: 'retry', delayMilliseconds: config.operatorDelayMilliseconds, code, reason };
  }
  return { type: 'fail', code, reason };
};

const readJob = async (config, job) => {
  try {
    const data = parseJob(await openJob(job.data, config.codec), {
      signingKeys: config.signingKeys,
    });
    return { data, strategy: strategyOfData(data) };
  } catch (error) {
    return { outcome: unreadOutcome(config, job, error) };
  }
};

/**
 * Makes the handler of jobs, for any queue driver.
 *
 * @param options `transport`; `renderer`, for template jobs; `audit`,
 * `auditStrict`; `signingKeys`, when only signed jobs are sent; `codec`,
 * which opens sealed jobs;
 * `resolveAttachment(ref, { job, attachment, signal })`;
 * `checkJob(data, job)`; `classify({ receipt, job })`; `backoff`,
 * `operatorDelayMilliseconds` (5 minutes), `rateLimitScope` ('job'),
 * `maxRedeliveries` (3), `redelivered` ('send');
 * `logger`, `random`, `now`.
 * @returns The handler: `(job, signal) => Promise<QueueOutcome>`, which does
 * not throw.
 * @throws {TypeError} If an option is invalid.
 */
// A run on its diagnostics channel: the job, its outcome and its time, no data.
const publishRun = (job, outcome, startedMs) =>
  publish(channels.queueJob, () => ({
    jobId: job?.id,
    name: job?.name,
    attempt: job?.attempt,
    outcome: outcome?.type,
    code: outcome?.code,
    durationMs: performance.now() - startedMs,
  }));

const createJobHandler = (options) => {
  const config = createHandlerConfig(options);
  const handle = runJob(config);
  return async (job, signal) => {
    const startedMs = performance.now();
    const outcome = await handle(job, signal);
    publishRun(job, outcome, startedMs);
    return outcome;
  };
};

const runJob = (config) => async (job, signal) => {
  const read = await readJob(config, job);
  if (read.outcome !== undefined) return read.outcome;
  const run = {
    config,
    job,
    data: read.data,
    strategy: read.strategy,
    signal,
    started: config.now(),
    base: baseAuditOf(job, read.data, read.strategy),
  };
  if (job.redelivered) {
    config.log.write(
      'warn',
      () => ({ jobId: job.id, attempt: job.attempt, redeliveries: job.redeliveries }),
      'queue.job.redelivered',
    );
  }
  config.log.write(
    'debug',
    () => ({
      jobId: job.id,
      attempt: job.attempt,
      channel: read.data.channel ?? 'email',
      template: read.data.template,
      priority: read.data.priority,
    }),
    'queue.job.started',
  );
  try {
    return await attempt(run);
  } catch (error) {
    // What escaped the steps: a bug of this worker, or a sink or logger
    // that threw where it is not guarded. Told, not only failed.
    const reason = reasonOf(messageOf(error), run.data);
    if (!config.log.hasLogger) {
      warnThrown(config.log, 'The worker of the queue', error, 'MAILER_QUEUE_WORKER_THREW');
    }
    config.log.write(
      'error',
      () => ({ jobId: job.id, reason, code: 'MAILER_QUEUE_WORKER_THREW' }),
      'queue.worker.error',
    );
    return { type: 'fail', code: 'queue.thrown', reason };
  }
};

module.exports = { createJobHandler };
