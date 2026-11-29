// Not ported: tests of the memory queue and the polling driver of ./queue.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  QueueLeaseLostError,
  createMemoryQueue,
  createPollingDriver,
} = require('../../src/queue/index.js');
const { manualClock } = require('../helpers/queue/clock.js');

const requestOf = (id, extra = {}) => ({
  id,
  name: 'mail',
  data: { n: id },
  hash: `h-${id}`,
  priority: 'normal',
  maxAttempts: 3,
  enqueuedAt: 0,
  unique: true,
  ...extra,
});

// Runs the consumer until the queue drains, recording the order of the runs.
const consumeAll = async (queue, handler, options = {}) => {
  const consumer = queue.consume(handler, options);
  await queue.drain();
  await consumer.close();
};

describe('Queue', () => {
  it('should run jobs of the memory queue by priority, then time, then order', async () => {
    const clock = manualClock(1000);
    const queue = createMemoryQueue({ now: clock.now, sleep: clock.sleep });
    await queue.enqueue(requestOf('low', { priority: 'low', enqueuedAt: 1 }));
    await queue.enqueue(requestOf('n1', { enqueuedAt: 3 }));
    await queue.enqueue(requestOf('n0', { enqueuedAt: 2 }));
    await queue.enqueue(requestOf('high', { priority: 'high', enqueuedAt: 4 }));
    await queue.enqueue(requestOf('n2', { enqueuedAt: 2 }));
    const order = [];
    await consumeAll(queue, async (job) => {
      order.push(job.id);
      return { type: 'ack' };
    });
    assert.deepStrictEqual(order, ['high', 'n0', 'n2', 'n1', 'low']);
    assert.deepStrictEqual(
      queue.list().map((job) => job.state),
      ['completed', 'completed', 'completed', 'completed', 'completed'],
    );
  });

  it('should take a job enqueued again under its id as a duplicate while it is kept', async () => {
    const queue = createMemoryQueue({ retainFinished: 1 });
    assert.deepStrictEqual(await queue.enqueue(requestOf('a')), { id: 'a', duplicate: false });
    assert.deepStrictEqual(await queue.enqueue(requestOf('a', { hash: 'other' })), {
      id: 'a',
      duplicate: true,
      existingHash: 'h-a',
    });
    await queue.enqueue(requestOf('b'));
    await consumeAll(queue, async () => ({ type: 'ack', result: { ok: true } }));
    // Past what it retains of the finished jobs, an id is new again.
    assert.strictEqual(queue.get('a'), undefined);
    assert.deepStrictEqual(queue.get('b').result, { ok: true });
    assert.strictEqual((await queue.enqueue(requestOf('a'))).duplicate, false);
    await assert.rejects(queue.enqueue({ id: '' }), {
      code: 'ALX_ERR_INVALID_ARGUMENT',
      message: /takes a job request/,
    });
    const full = createMemoryQueue({ maxJobs: 1 });
    await full.enqueue(requestOf('x'));
    await assert.rejects(full.enqueue(requestOf('y')), {
      name: 'MailerRangeError',
      code: 'ALX_ERR_LIMIT_EXCEEDED',
      message: /holds 1 jobs/,
    });
    // It gives back a copy of the data, never what was enqueued.
    const data = { nested: { value: 1 } };
    const own = createMemoryQueue();
    await own.enqueue(requestOf('c', { data }));
    data.nested.value = 2;
    assert.deepStrictEqual(own.get('c').data, { nested: { value: 1 } });
  });

  it('should make retries wait their delay, count attempts, and spend none on a release', async () => {
    const clock = manualClock(0);
    const queue = createMemoryQueue({
      now: clock.now,
      sleep: clock.sleep,
      pollIntervalMilliseconds: 100,
    });
    await queue.enqueue(requestOf('a', { maxAttempts: 3 }));
    const runs = [];
    let released = false;
    const consumer = queue.consume(async (job) => {
      runs.push([job.attempt, clock.now()]);
      if (!released) {
        released = true;
        return { type: 'release', delayMilliseconds: 50 };
      }
      return { type: 'retry', delayMilliseconds: 500, code: 'x', reason: 'busy' };
    });
    await queue.drain();
    assert.strictEqual(queue.get('a').state, 'delayed');
    clock.advance(50);
    queue.wake();
    await queue.drain();
    clock.advance(500);
    queue.wake();
    await queue.drain();
    clock.advance(500);
    queue.wake();
    await queue.drain();
    await consumer.close();
    // The release ran the first attempt again; the third retry failed the job.
    assert.deepStrictEqual(runs, [
      [1, 0],
      [1, 50],
      [2, 550],
      [3, 1050],
    ]);
    const job = queue.get('a');
    assert.deepStrictEqual(
      [job.state, job.attempt, job.failure.code],
      ['failed', 3, 'queue.attempts_exhausted'],
    );
  });

  it('should not run a job before its time, and pause the queue on a queue-wide retry', async () => {
    const clock = manualClock(0);
    const queue = createMemoryQueue({
      now: clock.now,
      sleep: clock.sleep,
      pollIntervalMilliseconds: 1000,
    });
    await queue.enqueue(requestOf('later', { availableAt: 2000 }));
    await queue.enqueue(requestOf('now'));
    await queue.enqueue(requestOf('next'));
    const runs = [];
    const consumer = queue.consume(async (job) => {
      runs.push([job.id, clock.now()]);
      if (job.id === 'now') {
        return { type: 'retry', delayMilliseconds: 300, code: 'rate', reason: 'r', scope: 'queue' };
      }
      return { type: 'ack' };
    });
    await queue.drain();
    assert.deepStrictEqual(runs, [['now', 0]]);
    clock.advance(300);
    queue.wake();
    await queue.drain();
    // Paused, nothing ran; then the job ready the longest goes first.
    assert.deepStrictEqual(runs.slice(1), [
      ['next', 300],
      ['now', 300],
    ]);
    clock.advance(1700);
    queue.wake();
    await queue.drain();
    await consumer.close();
    assert.deepStrictEqual(runs.at(-1), ['later', 2000]);
  });

  it('should bring back a job whose lease ran out, redelivered, and ignore its late settle', async () => {
    const clock = manualClock(0);
    const queue = createMemoryQueue({
      now: clock.now,
      sleep: clock.sleep,
      leaseMilliseconds: 1000,
    });
    await queue.enqueue(requestOf('a'));
    let release;
    const first = new Promise((resolve) => {
      release = resolve;
    });
    const seen = [];
    const consumer = queue.consume(
      async (job, signal) => {
        seen.push([job.attempt, job.redelivered]);
        if (seen.length === 1) {
          await first;
          return { type: 'ack', result: { from: 'first' } };
        }
        return { type: 'ack', result: { from: 'second' } };
      },
      { concurrency: 2 },
    );
    await new Promise(setImmediate);
    // The lease is not kept (the keeper runs on a real timer), and runs out.
    clock.advance(1001);
    queue.wake();
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    await queue.drain();
    await consumer.close();
    assert.deepStrictEqual(seen, [
      [1, false],
      [1, true],
    ]);
    assert.deepStrictEqual(queue.get('a').result, { from: 'second' });
  });

  it('should keep a lease in the polling driver while its job runs, and abort it when lost', async () => {
    const leases = [];
    let extended = 0;
    let kept = true;
    const settled = [];
    const source = {
      id: 'fake-source',
      enqueue: async () => ({ id: 'x', duplicate: false }),
      reserve: async () => {
        if (leases.length > 0) return {};
        const lease = {
          job: { id: 'j', name: 'mail', data: {}, attempt: 1, maxAttempts: 1, redelivered: false },
          token: 't',
        };
        leases.push(lease);
        return { lease };
      },
      extend: async () => {
        extended++;
        return kept;
      },
      ack: async (lease) => settled.push(['ack', lease.token]),
      retry: async () => settled.push(['retry']),
      fail: async (lease, failure) => settled.push(['fail', failure.code]),
      release: async () => settled.push(['release']),
    };
    const driver = createPollingDriver(source, {
      leaseMilliseconds: 30,
      pollIntervalMilliseconds: 5,
    });
    assert.strictEqual(driver.id, 'fake-source');
    assert.deepStrictEqual(await driver.enqueue({}), { id: 'x', duplicate: false });
    let reason;
    const consumer = driver.consume(async (job, signal) => {
      await new Promise((resolve) => setTimeout(resolve, 35));
      kept = false;
      await new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true }));
      reason = signal.reason;
      return { type: 'ack' };
    });
    await new Promise((resolve) => setTimeout(resolve, 120));
    await consumer.close();
    assert.ok(extended >= 2);
    assert.ok(reason instanceof QueueLeaseLostError);
    assert.deepStrictEqual([reason.jobId, reason.message], ['j', 'The lease of job j was lost.']);
    // The run of a lost lease is not settled.
    assert.deepStrictEqual(settled, []);
  });

  it('should settle every outcome in the polling driver, and survive its source failing', async (t) => {
    const warnings = [];
    const listener = (warning) => warnings.push(warning.code);
    process.on('warning', listener);
    t.after(() => process.off('warning', listener));
    const outcomes = [
      { type: 'ack', result: { a: 1 } },
      { type: 'retry', delayMilliseconds: 10, code: 'c', reason: 'r', scope: 'queue' },
      { type: 'fail', code: 'f', reason: 'r' },
      { type: 'release' },
      { type: 'release', delayMilliseconds: 5 },
      'throw',
      { type: 'nonsense' },
      { type: 'ack' },
    ];
    const settled = [];
    let reserveFailed = false;
    let index = 0;
    const now = () => 1000;
    const source = {
      id: 's',
      enqueue: async () => ({}),
      reserve: async () => {
        if (!reserveFailed) {
          reserveFailed = true;
          throw new Error('store down');
        }
        if (index >= outcomes.length) return { nextAvailableAt: 1500 };
        const attempt = index === 1 ? 1 : 2;
        return { lease: { job: { id: `j${index}`, attempt, maxAttempts: 2 }, token: `t${index}` } };
      },
      extend: async () => true,
      ack: async (lease, result) => {
        settled.push(['ack', lease.token, result]);
        if (lease.token === 't7') throw new Error('ack failed');
      },
      retry: async (lease, availableAt, failure) =>
        settled.push(['retry', availableAt, failure.code]),
      fail: async (lease, failure) => settled.push(['fail', failure.code]),
      release: async (lease, availableAt) => settled.push(['release', availableAt]),
      pause: async (until) => settled.push(['pause', until]),
    };
    const driver = createPollingDriver(source, {
      pollIntervalMilliseconds: 2,
      now,
      defaultRetryDelayMilliseconds: 7,
    });
    const consumer = driver.consume(async () => {
      const outcome = outcomes[index++];
      if (outcome === 'throw') throw new Error('handler bug');
      return outcome;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    await consumer.close();
    assert.deepStrictEqual(settled, [
      ['ack', 't0', { a: 1 }],
      ['pause', 1010],
      ['retry', 1010, 'c'],
      ['fail', 'f'],
      ['release', undefined],
      ['release', 1005],
      // The handler threw on its second attempt of two: the retry it gets fails it.
      ['fail', 'queue.attempts_exhausted'],
      ['fail', 'queue.invalid_outcome'],
      ['ack', 't7', undefined],
    ]);
    assert.ok(warnings.includes('MAILER_QUEUE_HANDLER_THREW'));
  });

  it('should tell a handler that throws to the logger of the queue, and nothing with logger: false', async (t) => {
    const warned = [];
    t.mock.method(process, 'emitWarning', (_text, options) => warned.push(options?.code));
    const records = [];
    const logger = { warn: (record, message) => records.push([record.code, message]) };
    for (const option of [false, logger]) {
      const clock = manualClock(0);
      const queue = createMemoryQueue({ now: clock.now, sleep: clock.sleep, logger: option });
      await queue.enqueue(requestOf('a', { maxAttempts: 1 }));
      await consumeAll(queue, async () => {
        throw new Error('handler bug');
      });
      const job = queue.get('a');
      assert.deepStrictEqual([job.state, job.failure.code], ['failed', 'queue.attempts_exhausted']);
    }
    assert.deepStrictEqual(warned, []);
    assert.deepStrictEqual(records, [
      ['MAILER_QUEUE_HANDLER_THREW', 'The handler of a queue threw: handler bug'],
    ]);
  });

  it('should wait for the jobs in flight when closing, then abort them past its timeout', async () => {
    const queue = createMemoryQueue({ pollIntervalMilliseconds: 5 });
    await queue.enqueue(requestOf('slow'));
    let aborted;
    const consumer = queue.consume(
      (job, signal) =>
        new Promise((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              aborted = signal.reason;
              resolve({ type: 'release' });
            },
            { once: true },
          );
        }),
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    await consumer.close({ timeoutMilliseconds: 10 });
    assert.strictEqual(aborted?.name, 'AbortError');
    // Given back: not attempted, its attempt not spent.
    assert.deepStrictEqual([queue.get('slow').state, queue.get('slow').attempt], ['waiting', 0]);
    // A consumer whose signal aborts stops too.
    const stop = new AbortController();
    const stopped = queue.consume(async () => ({ type: 'ack' }), { signal: stop.signal });
    stop.abort();
    await stopped.close();
    const already = new AbortController();
    already.abort();
    await queue.consume(async () => ({ type: 'ack' }), { signal: already.signal }).close();
  });

  it('should check the source and options of the polling driver', () => {
    assert.throws(() => createPollingDriver({}), /has enqueue/);
    const source = {
      id: 1,
      enqueue() {},
      reserve() {},
      extend() {},
      ack() {},
      retry() {},
      fail() {},
      release() {},
    };
    assert.throws(() => createPollingDriver(source), /has an id/);
    const named = { ...source, id: 's' };
    assert.throws(() => createPollingDriver(named, { leaseMilliseconds: 0 }), /leaseMilliseconds/);
    assert.throws(() => createPollingDriver(named, { sleep: 1 }), /sleep/);
    const driver = createPollingDriver(named);
    assert.throws(() => driver.consume(), /needs a handler/);
    assert.throws(() => driver.consume(() => {}, { concurrency: 0 }), /concurrency/);
    assert.throws(() => createMemoryQueue({ maxJobs: 0 }), /maxJobs/);
    assert.throws(() => createMemoryQueue({ now: 1 }), /now/);
  });

  it('should let a job that runs longer than its lease keep it, and run it once', async () => {
    const queue = createMemoryQueue({ leaseMilliseconds: 30, pollIntervalMilliseconds: 5 });
    await queue.enqueue(requestOf('long'));
    const runs = [];
    const consumer = queue.consume(
      async (job) => {
        runs.push(job.redelivered);
        await new Promise((resolve) => setTimeout(resolve, 90));
        return { type: 'ack' };
      },
      { concurrency: 2 },
    );
    await queue.drain();
    await consumer.close();
    assert.deepStrictEqual(runs, [false]);
    assert.strictEqual(queue.get('long').state, 'completed');
  });

  it('should lend each of many jobs from the memory queue without looking through them all', async () => {
    // Looking through every open job on each reserve made draining 30000 of
    // them take some 9e8 steps: seconds, where heaps take milliseconds.
    const { source } = createMemoryQueue({ now: () => 0, retainFinished: 10 });
    const count = 30_000;
    for (let index = 0; index < count; index++) {
      await source.enqueue({
        id: `j${index}`,
        name: 'mail',
        data: {},
        hash: 'h',
        priority: index % 3 === 0 ? 'high' : 'normal',
        maxAttempts: 1,
        enqueuedAt: 0,
      });
    }
    const started = performance.now();
    let previous = 'high';
    for (let index = 0; index < count; index++) {
      const { lease } = await source.reserve(60_000);
      const rank = Number(lease.job.id.slice(1)) % 3 === 0 ? 'high' : 'normal';
      assert.ok(previous === rank || previous === 'high', 'high before normal');
      previous = rank;
      await source.ack(lease, null);
    }
    assert.deepStrictEqual(await source.reserve(60_000), {});
    assert.ok(performance.now() - started < 3000, `${performance.now() - started} ms`);
  });

  it('should tell a settle its source fenced off, as the job may run twice', async () => {
    const records = [];
    const logger = { warn: (record, message) => records.push([message, record]) };
    let reserved = false;
    const source = {
      id: 'fenced',
      enqueue: async () => ({ id: 'x', duplicate: false }),
      reserve: async () => {
        if (reserved) return {};
        reserved = true;
        const job = {
          id: 'j',
          name: 'mail',
          data: {},
          attempt: 1,
          maxAttempts: 1,
          redelivered: false,
        };
        return { lease: { job, token: 't' } };
      },
      extend: async () => true,
      // The lease ran out between the run and its settling.
      ack: async () => false,
      retry: async () => true,
      fail: async () => true,
      release: async () => undefined,
    };
    const driver = createPollingDriver(source, { pollIntervalMilliseconds: 5, logger });
    const consumer = driver.consume(async () => ({ type: 'ack' }));
    while (records.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    await consumer.close();
    assert.deepStrictEqual(records[0], [
      'queue.settle_fenced',
      { component: 'queue', queue: 'fenced', jobId: 'j', outcome: 'ack' },
    ]);
  });

  it('should stop a run whose lease cannot be extended before the lease runs out', async () => {
    let reserved = false;
    const settled = [];
    const records = [];
    const source = {
      id: 'unkept',
      enqueue: async () => ({ id: 'x', duplicate: false }),
      reserve: async () => {
        if (reserved) return {};
        reserved = true;
        const job = {
          id: 'j',
          name: 'mail',
          data: {},
          attempt: 1,
          maxAttempts: 1,
          redelivered: false,
        };
        return { lease: { job, token: 't' } };
      },
      // The store is out of reach: no extend answers.
      extend: async () => {
        throw new Error('connection reset');
      },
      ack: async () => settled.push('ack'),
      retry: async () => settled.push('retry'),
      fail: async () => settled.push('fail'),
      release: async () => settled.push('release'),
    };
    const logger = { warn: (record, message) => records.push(message) };
    const driver = createPollingDriver(source, {
      leaseMilliseconds: 60,
      pollIntervalMilliseconds: 5,
      logger,
    });
    const started = Date.now();
    let onStopped;
    const stoppedOnce = new Promise((resolve) => {
      onStopped = resolve;
    });
    const consumer = driver.consume(
      (job, signal) =>
        new Promise((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              onStopped({ reason: signal.reason, after: Date.now() - started });
              resolve({ type: 'ack' });
            },
            { once: true },
          );
        }),
    );
    const stopped = await Promise.race([
      stoppedOnce,
      new Promise((resolve) => setTimeout(resolve, 1000)),
    ]);
    await consumer.close({ timeoutMilliseconds: 50 });
    assert.ok(stopped?.reason instanceof QueueLeaseLostError);
    // Two keeps failed (at 20 and 40 ms): the third would come after the lease.
    assert.ok(stopped.after < 60, `${stopped.after} ms`);
    assert.deepStrictEqual(settled, []);
    assert.ok(records.includes('queue.lease.extend_failed'));
    assert.ok(records.includes('queue.lease.lost'));
  });

  it('should stop a run at its second failed keep, though its timer fired a moment early', async () => {
    // Before: the run stopped when the next keep would come at or past the
    // end of the lease, so a second keep whose timer fired 1 ms early (39 of
    // 60 ms, as the time the event loop cached allows) let the run go on to
    // a third, at the end of the lease, when another worker may take the job.
    let reserved = false;
    let keeps = 0;
    const source = {
      id: 'early',
      enqueue: async () => ({ id: 'x', duplicate: false }),
      reserve: async () => {
        if (reserved) return {};
        reserved = true;
        const job = { id: 'j', name: 'mail', data: {}, attempt: 1, maxAttempts: 1 };
        return { lease: { job, token: 't' } };
      },
      extend: async () => {
        keeps++;
        throw new Error('connection reset');
      },
      ack: async () => {},
      retry: async () => {},
      fail: async () => {},
      release: async () => {},
    };
    // The lease is taken at 0, the keeps fail at 19, 39 and 59 ms.
    const times = [0, 19, 39, 59];
    let reads = 0;
    const driver = createPollingDriver(source, {
      leaseMilliseconds: 60,
      pollIntervalMilliseconds: 5,
      now: () => times[Math.min(reads++, times.length - 1)],
      logger: false,
    });
    let onStopped;
    const stoppedOnce = new Promise((resolve) => {
      onStopped = resolve;
    });
    const consumer = driver.consume(
      (job, signal) =>
        new Promise((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              onStopped({ reason: signal.reason, keeps });
              resolve({ type: 'ack' });
            },
            { once: true },
          );
        }),
    );
    const stopped = await Promise.race([
      stoppedOnce,
      new Promise((resolve) => setTimeout(resolve, 1000)),
    ]);
    await consumer.close({ timeoutMilliseconds: 50 });
    assert.ok(stopped?.reason instanceof QueueLeaseLostError);
    assert.strictEqual(stopped.keeps, 2);
  });

  it('should leave out of the records of a failing source the addresses its errors name', async () => {
    // A store's error can quote what it was given, such as a duplicate key
    // holding an address.
    const failure = () => new Error('E11000 dup key: { key: "welcome:ann@example.com" }');
    let reserves = 0;
    const source = {
      id: 'failing',
      enqueue: async () => ({}),
      reserve: async () => {
        reserves++;
        if (reserves === 1) throw failure();
        if (reserves > 2) return {};
        const job = { id: 'j', name: 'mail', data: {}, attempt: 1, maxAttempts: 1 };
        return { lease: { job, token: 't' } };
      },
      extend: async () => {
        throw failure();
      },
      ack: async () => {
        throw failure();
      },
      retry: async () => {},
      fail: async () => {},
      release: async () => {},
    };
    const records = Object.create(null);
    let onSettleFailed;
    const settleFailed = new Promise((resolve) => {
      onSettleFailed = resolve;
    });
    const logger = {
      warn: (record, message) => {
        records[message] = record;
        if (message === 'queue.settle_failed') onSettleFailed();
      },
    };
    const driver = createPollingDriver(source, {
      leaseMilliseconds: 300,
      pollIntervalMilliseconds: 2,
      logger,
    });
    const consumer = driver.consume(async () => {
      // Long enough for one keep of the lease (every 100 ms), which fails, and
      // short of a second, after which the lease would be given up.
      await new Promise((resolve) => setTimeout(resolve, 150));
      return { type: 'ack' };
    });
    await Promise.race([settleFailed, new Promise((resolve) => setTimeout(resolve, 2000))]);
    await consumer.close();
    for (const name of [
      'queue.reserve_failed',
      'queue.lease.extend_failed',
      'queue.settle_failed',
    ]) {
      assert.strictEqual(
        records[name]?.error,
        'E11000 dup key: { key: "welcome:[REDACTED]" }',
        name,
      );
    }
  });

  it('should keep no data of a job done with, unless told, and still tell its duplicates', async () => {
    const cases = [
      [undefined, [false, true]],
      ['all', [true, true]],
      ['none', [false, false]],
    ];
    for (const [retainData, [completedKeeps, failedKeeps]] of cases) {
      const queue = createMemoryQueue({ retainData });
      await queue.enqueue(requestOf('done'));
      await queue.enqueue(requestOf('refused'));
      for (let index = 0; index < 2; index++) {
        const { lease } = await queue.source.reserve(1000);
        if (lease.job.id === 'done') await queue.source.ack(lease, null);
        else await queue.source.fail(lease, { code: 'x', reason: 'y' });
      }
      assert.strictEqual('data' in queue.get('done'), completedKeeps, `${retainData} done`);
      assert.strictEqual('data' in queue.get('refused'), failedKeeps, `${retainData} refused`);
      assert.deepStrictEqual(await queue.enqueue(requestOf('done')), {
        id: 'done',
        duplicate: true,
        existingHash: 'h-done',
      });
    }
    assert.throws(() => createMemoryQueue({ retainData: 'some' }), /retainData must be/);
  });

  it('should keep a completed job in the memory queue for the window of duplicates, a failed one longer', async () => {
    const clock = manualClock(0);
    const queue = createMemoryQueue({
      now: clock.now,
      dedupeWindowSeconds: 60,
      retainFailedSeconds: 120,
    });
    await queue.enqueue(requestOf('done'));
    await queue.enqueue(requestOf('refused'));
    for (let index = 0; index < 2; index++) {
      const { lease } = await queue.source.reserve(1000);
      if (lease.job.id === 'done') await queue.source.ack(lease, null);
      else await queue.source.fail(lease, { code: 'x', reason: 'y' });
    }
    clock.advance(59_999);
    assert.strictEqual((await queue.enqueue(requestOf('done'))).duplicate, true);
    clock.advance(1);
    // Past its window, the key is forgotten: the same id is a new job.
    assert.strictEqual((await queue.enqueue(requestOf('done'))).duplicate, false);
    assert.strictEqual(queue.get('refused').state, 'failed');
    clock.advance(60_000);
    assert.strictEqual(queue.get('refused'), undefined);
    // The count bound drops the oldest finished first, of either kind.
    const small = createMemoryQueue({ now: clock.now, retainFinished: 1 });
    await small.enqueue(requestOf('a'));
    await small.enqueue(requestOf('b'));
    await small.source.fail((await small.source.reserve(1000)).lease, { code: 'x', reason: 'y' });
    await small.source.ack((await small.source.reserve(1000)).lease, null);
    assert.deepStrictEqual(
      small.list().map((job) => job.id),
      ['b'],
    );
    assert.throws(() => createMemoryQueue({ dedupeWindowSeconds: 0 }), /dedupeWindowSeconds/);
  });

  it('should wake one waiting lane on a change, not every lane, and keep the change when all are busy', async () => {
    const clock = manualClock(0);
    let listener;
    let reserves = 0;
    const source = {
      id: 'waking',
      enqueue: async () => ({ id: 'x', duplicate: false }),
      reserve: async () => {
        reserves++;
        return {};
      },
      extend: async () => true,
      ack: async () => true,
      retry: async () => true,
      fail: async () => true,
      release: async () => true,
      subscribe: (wake) => {
        listener = wake;
        return () => {};
      },
    };
    const driver = createPollingDriver(source, {
      now: clock.now,
      sleep: clock.sleep,
      pollIntervalMilliseconds: 60_000,
    });
    const consumer = driver.consume(async () => ({ type: 'ack' }), { concurrency: 4 });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    await settle();
    assert.strictEqual(reserves, 4);
    listener();
    await settle();
    // One job enqueued: one lane reserves, three wait on.
    assert.strictEqual(reserves, 5);
    listener();
    listener();
    await settle();
    assert.strictEqual(reserves, 7);
    await consumer.close({ timeoutMilliseconds: 10 });
  });

  it('should pause that tenant’s jobs on a retry of a tenant’s scope, not the others', async () => {
    const clock = manualClock(10);
    const queue = createMemoryQueue({ now: clock.now, sleep: clock.sleep });
    await queue.enqueue(requestOf('a1', { tenantId: 'a' }));
    await queue.enqueue(requestOf('a2', { tenantId: 'a', enqueuedAt: 1 }));
    await queue.enqueue(requestOf('b1', { tenantId: 'b', enqueuedAt: 2 }));
    const runs = [];
    const consumer = queue.consume(async (job) => {
      runs.push(job.id);
      if (job.id === 'a1' && job.attempt === 1) {
        return {
          type: 'retry',
          delayMilliseconds: 60_000,
          code: 'rate',
          reason: 'limited',
          scope: 'tenant',
        };
      }
      return { type: 'ack' };
    });
    await queue.drain();
    // a2 waits with a1 for the pause of tenant a; b1 goes.
    assert.deepStrictEqual(runs, ['a1', 'b1']);
    clock.advance(60_000);
    queue.wake();
    await queue.drain();
    await consumer.close();
    assert.deepStrictEqual(runs.toSorted(), ['a1', 'a1', 'a2', 'b1']);
  });

  it('should tell what the memory queue holds, list its failed jobs and retry one', async () => {
    const clock = manualClock(10_000);
    const queue = createMemoryQueue({ now: clock.now });
    await queue.enqueue(requestOf('r1', { enqueuedAt: 4000 }));
    await queue.enqueue(requestOf('later', { availableAt: 99_999 }));
    for (const id of ['f2', 'f1', 'f3']) {
      await queue.enqueue(requestOf(id, { enqueuedAt: 9000, priority: 'high' }));
    }
    for (let index = 0; index < 3; index++) {
      const { lease } = await queue.source.reserve(1000);
      await queue.source.fail(lease, { code: 'x.rejected', reason: 'no' });
    }
    await queue.source.pause(20_000, { tenantId: 'acme' });
    const stats = queue.stats();
    assert.deepStrictEqual(
      [stats.ready, stats.delayed, stats.active, stats.completed, stats.failed],
      [1, 1, 0, 0, 3],
    );
    assert.strictEqual(stats.oldestReadyMilliseconds, 6000);
    assert.deepStrictEqual(stats.pausedTenants, [{ tenantId: 'acme', until: 20_000 }]);
    await queue.resume({ tenantId: 'acme' });
    assert.strictEqual(queue.stats().pausedTenants, undefined);
    // In the order of their ids, a page at a time.
    assert.deepStrictEqual(
      queue.failed({ limit: 2 }).map((job) => job.id),
      ['f1', 'f2'],
    );
    assert.deepStrictEqual(
      queue.failed({ after: 'f2' }).map((job) => job.id),
      ['f3'],
    );
    assert.strictEqual(queue.retryFailed('f1'), true);
    assert.strictEqual(queue.retryFailed('f1'), false);
    assert.strictEqual(queue.retryFailed('r1'), false);
    const again = queue.get('f1');
    assert.deepStrictEqual([again.state, again.attempt, again.failure], ['waiting', 0, undefined]);
    // A job whose data was dropped cannot go again.
    const none = createMemoryQueue({ now: clock.now, retainData: 'none' });
    await none.enqueue(requestOf('x'));
    await none.source.fail((await none.source.reserve(1000)).lease, { code: 'x', reason: 'y' });
    assert.throws(() => none.retryFailed('x'), {
      code: 'ALX_ERR_INVALID_ARGUMENT',
      message: /keeps no data/,
    });
    assert.throws(() => queue.failed({ limit: 0 }), /limit/);
  });
});
