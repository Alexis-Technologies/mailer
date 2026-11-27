// Not ported: a queue driver over BullMQ, whose `Queue` and `Worker` the
// application passes in, so the package depends on neither BullMQ nor Redis.
// A job's id is its key, so an enqueue again is one job while BullMQ keeps
// it; its attempts and backoff are the queue's; its priority is ranked from
// 1, as 0 in BullMQ runs before every prioritized job.

const { describeThrown, warnThrown } = require('../internal/callback.js');
const { channelOfJob } = require('../internal/job-channel.js');
const { createLog } = require('../internal/log.js');
const { redactRecipients } = require('../internal/redact-addresses.js');
const { toUuid } = require('../internal/uuid.js');
const { checkOptionalFunction, checkPositiveInteger } = require('../internal/options.js');
const { checkRetainData, retentionOf } = require('../internal/queue-options.js');
const { settledWithin } = require('../internal/settle.js');
const {
  MAILER_BACKOFF_TYPE,
  createBullMQBackoffStrategy,
  isSettledError,
} = require('./backoff.js');
const { createBullMQProcessor } = require('./processor.js');
const { MailerTypeError } = require('../core/errors.js');

// What the driver sets on each job itself.
const RESERVED_JOB_OPTIONS = new Set([
  'attempts',
  'backoff',
  'jobId',
  'priority',
  'delay',
  'deduplication',
  'repeat',
  'parent',
  'lifo',
  'timestamp',
]);
const RESERVED_WORKER_OPTIONS = new Set(['connection', 'prefix', 'concurrency', 'autorun']);
// BullMQ's highest priority number, 2^21 - 1.
const MAX_PRIORITY = 2_097_151;
const DEFAULT_PRIORITIES = Object.freeze({ high: 1, normal: 2, low: 3 });
// The jobs of a batch read back at once to tell its duplicates.
const DUPLICATE_READS = 32;

const checkReserved = (options, reserved, what) => {
  if (options === undefined) return {};
  if (typeof options !== 'object' || options === null) {
    throw new MailerTypeError(`${what} must be an object.`, { code: 'ALX_ERR_INVALID_CONFIG' });
  }
  for (const name of Object.keys(options)) {
    if (reserved.has(name)) {
      throw new MailerTypeError(`${what}.${name} is set by the BullMQ driver.`, {
        code: 'ALX_ERR_INVALID_CONFIG',
      });
    }
  }
  return options;
};

const checkPriorities = (given) => {
  const priorities = { ...DEFAULT_PRIORITIES, ...given };
  for (const name of Object.keys(DEFAULT_PRIORITIES)) {
    const value = priorities[name];
    if (!Number.isInteger(value) || value < 1 || value > MAX_PRIORITY) {
      throw new MailerTypeError(
        `priorities.${name} must be an integer from 1 to ${MAX_PRIORITY}.`,
        { code: 'ALX_ERR_INVALID_CONFIG' },
      );
    }
  }
  return priorities;
};

const createDriverConfig = (options) => {
  const bullmq = options.bullmq;
  const QueueOrInstance = bullmq?.Queue;
  const owned = typeof QueueOrInstance === 'function';
  if (!owned && typeof QueueOrInstance?.add !== 'function') {
    throw new MailerTypeError(
      'createBullMQDriver needs bullmq: { Queue, Worker } of the bullmq package.',
      { code: 'ALX_ERR_INVALID_CONFIG' },
    );
  }
  if (bullmq.Worker !== undefined && typeof bullmq.Worker !== 'function') {
    throw new MailerTypeError('bullmq.Worker must be the Worker class.', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  const detectDuplicates = options.detectDuplicates ?? true;
  if (detectDuplicates !== true && detectDuplicates !== false && detectDuplicates !== 'bulk') {
    throw new MailerTypeError("detectDuplicates must be true, false or 'bulk'.", {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  const queueName = options.queueName ?? (owned ? 'mail' : QueueOrInstance.name);
  if (typeof queueName !== 'string' || queueName === '') {
    throw new MailerTypeError('queueName must be a name.', { code: 'ALX_ERR_INVALID_CONFIG' });
  }
  return {
    bullmq,
    owned,
    queueName,
    connection: options.connection,
    prefix: options.prefix,
    jobOptions: checkReserved(options.jobOptions, RESERVED_JOB_OPTIONS, 'jobOptions'),
    workerOptions: checkReserved(options.workerOptions, RESERVED_WORKER_OPTIONS, 'workerOptions'),
    priorities: checkPriorities(options.priorities),
    detectDuplicates,
    retainData: checkRetainData(options.retainData),
    now: checkOptionalFunction(options.now, 'now') ?? Date.now,
    // Kept by time, not by count: the window of duplicates does not shrink
    // under load.
    retention: retentionOf(options),
    logger: options.logger,
  };
};

const optionsOf = (config, request) => ({
  removeOnComplete: { age: config.retention.dedupeWindowSeconds },
  removeOnFail: { age: config.retention.retainFailedSeconds },
  ...config.jobOptions,
  jobId: request.id,
  timestamp: request.enqueuedAt,
  priority: config.priorities[request.priority] ?? config.priorities.normal,
  delay: request.availableAt === undefined ? 0 : Math.max(0, request.availableAt - config.now()),
  attempts: request.maxAttempts,
  backoff: { type: MAILER_BACKOFF_TYPE },
});

// Whether BullMQ held a job of the id already: its job then is the first one,
// enqueued at another time.
const duplicateOf = async (queue, request) => {
  const held = await queue.getJob(request.id);
  if (held === undefined || held === null || held.timestamp === request.enqueuedAt) {
    return { id: request.id, duplicate: false };
  }
  const answer = { id: request.id, duplicate: true };
  if (typeof held.data?.hash === 'string') answer.existingHash = held.data.hash;
  return answer;
};

// The channel of the event of a job of a channel; one of email names none,
// as the events of 1.x.
const channelFieldOf = (job) => {
  const channel = channelOfJob(job);
  return channel === undefined || channel === 'email' ? {} : { channel };
};

// Tells the audit of a job BullMQ gave up itself, which the handler never
// settled: it may have been sent, by a run that stalled after its send.
const auditLost = async (audit, job, error, log) => {
  const attempt = Math.max(1, job?.attemptsMade ?? 1);
  const event = {
    id: toUuid(`${job?.id}\u0000${attempt}\u0000delivery_unknown`),
    state: 'delivery_unknown',
    at: new Date().toISOString(),
    source: 'worker',
    correlationId:
      typeof job?.data?.correlationId === 'string' ? job.data.correlationId : `${job?.id}`,
    jobId: `${job?.id}`,
    attempt,
    ...channelFieldOf(job),
    error: {
      category: 'unknown',
      code: 'queue.lost',
      message: redactRecipients(String(error?.message ?? 'lost')).slice(0, 500),
      retryable: false,
    },
  };
  try {
    await audit.append(event);
  } catch (thrown) {
    warnThrown(log, 'The audit sink of a BullMQ queue', thrown, 'MAILER_AUDIT_FAILED');
  }
};

const startWorker = (config, queue, handler, consumeOptions, log) => {
  const { Worker } = config.bullmq;
  if (typeof Worker !== 'function') {
    throw new MailerTypeError(
      'A BullMQ driver consumes with bullmq.Worker, which it was not given.',
      { code: 'ALX_ERR_INVALID_CONFIG' },
    );
  }
  const concurrency = checkPositiveInteger(consumeOptions.concurrency ?? 1, 'concurrency');
  const workerOptions = config.workerOptions;
  // A retry of the whole queue needs BullMQ's limiter, which the manual
  // rate limit takes effect through.
  const limited = workerOptions.limiter !== undefined;
  // The queue's rateLimit, or the worker's in a BullMQ that has it there.
  const holder = {};
  const rateLimit = limited
    ? (milliseconds) =>
        typeof queue.rateLimit === 'function'
          ? queue.rateLimit(milliseconds)
          : holder.worker.rateLimit(milliseconds)
    : undefined;
  const processor = createBullMQProcessor(handler, {
    rateLimit,
    signal: consumeOptions.signal,
    retainData: config.retainData,
    now: config.now,
    logger: config.logger,
  });
  const worker = new Worker(config.queueName, processor, {
    ...workerOptions,
    connection: config.connection,
    prefix: config.prefix,
    concurrency,
    settings: {
      ...workerOptions.settings,
      backoffStrategy: createBullMQBackoffStrategy(workerOptions.settings?.backoffStrategy),
    },
  });
  holder.worker = worker;
  worker.on('error', (error) =>
    log.write('error', () => ({ error: describeThrown(error) }), 'queue.worker.error'),
  );
  worker.on('failed', (job, error) => {
    // A job BullMQ failed itself, such as one stalled too often, which the
    // handler never saw.
    if (!isSettledError(error)) {
      log.write(
        'error',
        () => ({ jobId: job?.id, reason: describeThrown(error) }),
        'queue.job.lost',
      );
      if (typeof consumeOptions.audit?.append === 'function') {
        auditLost(consumeOptions.audit, job, error, log);
      }
    }
  });
  worker.on('stalled', (jobId) => log.write('warn', () => ({ jobId }), 'queue.job.stalled'));
  const onAbort = () => {
    worker.close().catch(() => {});
  };
  consumeOptions.signal?.addEventListener('abort', onAbort, { once: true });
  return {
    worker,
    async close(closeOptions = {}) {
      consumeOptions.signal?.removeEventListener('abort', onAbort);
      const timeout = closeOptions.timeoutMilliseconds ?? 30_000;
      const closing = worker.close();
      if ((await settledWithin(closing, timeout)) === 'timeout') {
        // The jobs in flight are told to stop: one not yet sent goes back.
        processor.shutdown(new DOMException('The worker closed.', 'AbortError'));
        worker.cancelAllJobs?.('The worker closed.');
        if ((await settledWithin(closing, timeout)) === 'timeout') {
          log.write('warn', () => ({ timeoutMilliseconds: timeout }), 'queue.close_abandoned');
        }
      }
    },
  };
};

/**
 * Makes a queue driver over BullMQ.
 *
 * @param options `bullmq`: `{ Queue, Worker }` of the bullmq package, or
 * `{ Queue: queue }`, a queue of your own, which the driver does not close;
 * `connection`, `prefix`, `queueName` ('mail'); `jobOptions`, such as
 * `removeOnComplete`; `workerOptions`, such as `limiter` or
 * `lockDuration`; `priorities` (`{ high: 1, normal: 2, low: 3 }`);
 * `detectDuplicates` (true); `retainData` ('failed'), the finished jobs whose
 * data is kept; `dedupeWindowSeconds` (a day) and `retainFailedSeconds` (a
 * week), BullMQ's `removeOnComplete` and `removeOnFail`; `now`; `logger`.
 * @returns The driver, with `queue` and `createProcessor(handler)`.
 * @throws {TypeError} If an option is invalid.
 */
const createBullMQDriver = (options = {}) => {
  const config = createDriverConfig(options);
  const queue = config.owned
    ? new config.bullmq.Queue(config.queueName, {
        connection: config.connection,
        prefix: config.prefix,
      })
    : config.bullmq.Queue;
  const log = createLog(config.logger, { component: 'queue', queue: config.queueName });
  return {
    id: 'bullmq',
    queue,
    async enqueue(request) {
      await queue.add(request.name, request.data, optionsOf(config, request));
      if (!request.unique) return { id: request.id, duplicate: false };
      if (config.detectDuplicates === false) return { id: request.id, duplicate: undefined };
      return duplicateOf(queue, request);
    },
    async enqueueMany(requests) {
      const jobs = [];
      for (const request of requests) {
        jobs.push({ name: request.name, data: request.data, opts: optionsOf(config, request) });
      }
      await queue.addBulk(jobs);
      const results = [];
      for (const request of requests) {
        if (!request.unique) {
          results.push({ id: request.id, duplicate: false });
        } else if (config.detectDuplicates === 'bulk') {
          results.push(undefined);
        } else {
          results.push({ id: request.id, duplicate: undefined });
        }
      }
      // The jobs read back, so many at once rather than one round trip each.
      for (let start = 0; start < requests.length; start += DUPLICATE_READS) {
        const reads = [];
        const end = Math.min(start + DUPLICATE_READS, requests.length);
        for (let index = start; index < end; index++) {
          if (results[index] === undefined) reads.push(duplicateOf(queue, requests[index]));
        }
        const answers = await Promise.all(reads);
        let next = 0;
        for (let index = start; index < end; index++) {
          if (results[index] === undefined) results[index] = answers[next++];
        }
      }
      return results;
    },
    consume: (handler, consumeOptions = {}) =>
      startWorker(config, queue, handler, consumeOptions, log),
    createProcessor: (handler, processorOptions) =>
      createBullMQProcessor(handler, {
        retainData: config.retainData,
        now: config.now,
        logger: config.logger,
        ...processorOptions,
      }),
    async close() {
      if (config.owned) await queue.close();
    },
  };
};

module.exports = { createBullMQDriver };
