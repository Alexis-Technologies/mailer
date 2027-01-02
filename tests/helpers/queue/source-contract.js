// Not ported: the contract of a QueueSource, one set of cases every source
// that lends its jobs is held to (the memory queue, the MongoDB outbox on a
// fake collection and on MongoDB itself), so that their semantics stay one:
// the order of priorities, leases, redelivery, fencing, releases that spend
// no attempt, the pause, and the jobs of email and of the channels alike.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const START = Date.parse('2026-10-18T09:00:00Z');
const LEASE = 60_000;
// Past the end of a lease by more than the clocks of two workers may be apart.
const PAST_LEASE = LEASE + 10_000;

const requestOf = (id, extra = {}) => ({
  id,
  name: 'mail',
  data: { v: 1, id },
  hash: `hash-${id}`,
  priority: 'normal',
  maxAttempts: 5,
  enqueuedAt: START,
  ...extra,
});

/**
 * Registers the cases of the contract for a source.
 *
 * @param name The name of the source, in the names of the tests.
 * @param makeSource `({ now }) => Promise<{ source, cleanup? }>`: a new, empty
 * source on the clock given.
 * @param options `skip`, to register the cases skipped.
 */
const sourceContract = (name, makeSource, options = {}) => {
  const fair = (title, body) => {
    const fairOptions = { ...options, fairness: 'tenant' };
    it(title, { skip: options.skip }, async (t) => {
      let time = START;
      const clock = {
        now: () => time,
        advance(milliseconds) {
          time += milliseconds;
        },
      };
      const made = await makeSource({ now: clock.now, fairness: fairOptions.fairness });
      if (made.cleanup !== undefined) t.after(made.cleanup);
      await body(made.source, clock);
    });
  };
  const contract = (title, body) =>
    it(title, { skip: options.skip }, async (t) => {
      let time = START;
      const clock = {
        now: () => time,
        advance(milliseconds) {
          time += milliseconds;
        },
      };
      const made = await makeSource({ now: clock.now, fairness: options.fairness });
      if (made.cleanup !== undefined) t.after(made.cleanup);
      await body(made.source, clock);
    });

  describe(`Queue source (${name})`, () => {
    contract('should lend a job once, its first attempt, its data a copy', async (source) => {
      const request = requestOf('a');
      assert.deepStrictEqual(await source.enqueue(request), { id: 'a', duplicate: false });
      const { lease } = await source.reserve(LEASE);
      assert.strictEqual(lease.job.id, 'a');
      assert.strictEqual(lease.job.name, 'mail');
      assert.deepStrictEqual(lease.job.data, request.data);
      assert.notStrictEqual(lease.job.data, request.data);
      assert.strictEqual(lease.job.attempt, 1);
      assert.strictEqual(lease.job.maxAttempts, 5);
      assert.strictEqual(lease.job.redelivered, false);
      assert.strictEqual(typeof lease.token, 'string');
      assert.strictEqual((await source.reserve(LEASE)).lease, undefined);
    });

    contract(
      'should take an id enqueued again as a duplicate, with the hash it holds',
      async (source) => {
        await source.enqueue(requestOf('a'));
        const again = await source.enqueue(requestOf('a', { hash: 'other' }));
        assert.deepStrictEqual(again, { id: 'a', duplicate: true, existingHash: 'hash-a' });
      },
    );

    contract('should lend jobs by priority, then time, then order', async (source) => {
      await source.enqueue(requestOf('low', { priority: 'low' }));
      await source.enqueue(requestOf('n1'));
      await source.enqueue(requestOf('n0', { availableAt: START - 1000 }));
      // Of two due at once, the one enqueued first: a store orders them by time.
      await source.enqueue(requestOf('n2', { enqueuedAt: START + 1, availableAt: START }));
      await source.enqueue(requestOf('high', { priority: 'high' }));
      const order = [];
      for (let index = 0; index < 5; index++) {
        const { lease } = await source.reserve(LEASE);
        order.push(lease.job.id);
        await source.ack(lease, null);
      }
      assert.deepStrictEqual(order, ['high', 'n0', 'n1', 'n2', 'low']);
    });

    contract('should tell when a job not yet due is due', async (source, clock) => {
      await source.enqueue(requestOf('later', { availableAt: START + 5000 }));
      assert.deepStrictEqual(await source.reserve(LEASE), { nextAvailableAt: START + 5000 });
      clock.advance(5000);
      assert.strictEqual((await source.reserve(LEASE)).lease.job.id, 'later');
    });

    contract('should not bring back an acknowledged or failed job', async (source, clock) => {
      await source.enqueue(requestOf('done'));
      await source.enqueue(requestOf('failed'));
      for (let index = 0; index < 2; index++) {
        const { lease } = await source.reserve(LEASE);
        if (lease.job.id === 'done') await source.ack(lease, { provider: 'p' });
        else await source.fail(lease, { code: 'x', reason: 'y' });
      }
      clock.advance(LEASE * 2);
      assert.strictEqual((await source.reserve(LEASE)).lease, undefined);
    });

    contract('should bring a retry back when due, its next attempt', async (source, clock) => {
      await source.enqueue(requestOf('a'));
      const first = (await source.reserve(LEASE)).lease;
      await source.retry(first, START + 1000, { code: 'x', reason: 'y' });
      assert.deepStrictEqual(await source.reserve(LEASE), { nextAvailableAt: START + 1000 });
      clock.advance(1000);
      const second = (await source.reserve(LEASE)).lease;
      assert.strictEqual(second.job.attempt, 2);
      assert.strictEqual(second.job.redelivered, false);
    });

    contract('should spend no attempt on a release', async (source, clock) => {
      await source.enqueue(requestOf('a'));
      const first = (await source.reserve(LEASE)).lease;
      await source.release(first, START + 500);
      clock.advance(500);
      const again = (await source.reserve(LEASE)).lease;
      assert.strictEqual(again.job.attempt, 1);
      await source.release(again);
      assert.strictEqual((await source.reserve(LEASE)).lease.job.attempt, 1);
    });

    contract(
      'should lend the job of a lease that runs out again, redelivered',
      async (source, clock) => {
        await source.enqueue(requestOf('a'));
        const lost = (await source.reserve(LEASE)).lease;
        assert.strictEqual(lost.job.redeliveries, 0);
        clock.advance(LEASE / 2);
        assert.strictEqual(await source.extend(lost, LEASE), true);
        clock.advance(LEASE / 2 + 1);
        // Extended, it is still held.
        assert.strictEqual((await source.reserve(LEASE)).lease, undefined);
        clock.advance(LEASE);
        const again = (await source.reserve(LEASE)).lease;
        assert.strictEqual(again.job.id, 'a');
        assert.strictEqual(again.job.attempt, 1);
        assert.strictEqual(again.job.redelivered, true);
        assert.notStrictEqual(again.token, lost.token);
      },
    );

    contract(
      'should count the runs that end unsettled, and never count them down',
      async (source, clock) => {
        await source.enqueue(requestOf('poison'));
        for (let run = 0; run < 3; run++) {
          const { lease } = await source.reserve(LEASE);
          assert.strictEqual(lease.job.redeliveries, run);
          // The attempt is run again: only the count of lost runs grows.
          assert.strictEqual(lease.job.attempt, 1);
          clock.advance(PAST_LEASE);
        }
        const { lease } = await source.reserve(LEASE);
        assert.strictEqual(lease.job.redeliveries, 3);
        // A release or a retry counts nothing.
        await source.release(lease);
        const released = (await source.reserve(LEASE)).lease;
        assert.strictEqual(released.job.redeliveries, 3);
        await source.retry(released, START, { code: 'x', reason: 'y' });
        assert.strictEqual((await source.reserve(LEASE)).lease.job.redeliveries, 3);
      },
    );

    contract('should write nothing of a lost lease over the next one', async (source, clock) => {
      await source.enqueue(requestOf('a'));
      const lost = (await source.reserve(LEASE)).lease;
      clock.advance(PAST_LEASE);
      const held = (await source.reserve(LEASE)).lease;
      assert.strictEqual(await source.extend(lost, LEASE), false);
      // Each settling write of a lost lease writes nothing, and says so.
      assert.strictEqual(await source.ack(lost, null), false);
      assert.strictEqual(await source.fail(lost, { code: 'x', reason: 'y' }), false);
      assert.strictEqual(await source.release(lost), false);
      assert.strictEqual(await source.retry(lost, START, { code: 'x', reason: 'y' }), false);
      // The job is still the next holder's.
      assert.strictEqual((await source.reserve(LEASE)).lease, undefined);
      assert.strictEqual(await source.extend(held, LEASE), true);
      assert.strictEqual(await source.ack(held, null), true);
      clock.advance(LEASE * 3);
      assert.strictEqual((await source.reserve(LEASE)).lease, undefined);
    });

    contract(
      'should hold every job until the time of a pause, which only grows',
      async (source, clock) => {
        await source.enqueue(requestOf('a'));
        await source.pause(START + 2000);
        await source.pause(START + 1000);
        assert.deepStrictEqual(await source.reserve(LEASE), { nextAvailableAt: START + 2000 });
        clock.advance(2000);
        assert.strictEqual((await source.reserve(LEASE)).lease.job.id, 'a');
      },
    );

    contract('should give a job back the tenant of its request', async (source) => {
      await source.enqueue(requestOf('a', { tenantId: 'acme' }));
      await source.enqueue(requestOf('b'));
      const tenants = {};
      for (let index = 0; index < 2; index++) {
        const { lease } = await source.reserve(LEASE);
        tenants[lease.job.id] = lease.job.tenantId;
      }
      assert.deepStrictEqual(tenants, { a: 'acme', b: undefined });
    });

    contract(
      'should hold the jobs of a paused tenant alone, until the pause ends or is resumed',
      async (source, clock) => {
        await source.enqueue(requestOf('a1', { tenantId: 'a' }));
        await source.enqueue(
          requestOf('b1', { tenantId: 'b', enqueuedAt: START + 1, availableAt: START }),
        );
        await source.pause(START + 2000, { tenantId: 'a' });
        const { lease } = await source.reserve(LEASE);
        assert.strictEqual(lease.job.id, 'b1');
        await source.ack(lease, null);
        assert.deepStrictEqual(await source.reserve(LEASE), { nextAvailableAt: START + 2000 });
        clock.advance(2000);
        const resumed = (await source.reserve(LEASE)).lease;
        assert.strictEqual(resumed.job.id, 'a1');
        await source.retry(resumed, START + 2000, { code: 'x', reason: 'y' });
        await source.pause(START + 60_000, { tenantId: 'a' });
        assert.strictEqual((await source.reserve(LEASE)).lease, undefined);
        await source.resume({ tenantId: 'a' });
        assert.strictEqual((await source.reserve(LEASE)).lease.job.id, 'a1');
      },
    );

    contract(
      'should lend a job of a channel with its name and data, apart from email',
      async (source) => {
        const { prepareJob } = require('../../../src/queue/index.js');
        const now = () => START;
        const sms = prepareJob(
          {
            channel: 'sms',
            kind: 'content',
            to: '+380671234567',
            text: 'Code 1234',
            idempotencyKey: 'k',
          },
          { now },
        ).request;
        const email = prepareJob(
          {
            kind: 'content',
            from: 'a@example.com',
            to: 'b@example.com',
            subject: 's',
            content: { text: 't' },
            idempotencyKey: 'k',
          },
          { now },
        ).request;
        // A sealed job of a channel: its channel in `enc`, its name in clear.
        const sealed = requestOf('sealed', {
          name: 'push',
          data: {
            v: 2,
            hash: 'h',
            enqueuedAt: '2026-10-18T09:00:00.000Z',
            correlationId: 'c',
            enc: 'x',
          },
        });
        for (const request of [sms, email, sealed]) {
          assert.deepStrictEqual(await source.enqueue(request), {
            id: request.id,
            duplicate: false,
          });
        }
        assert.strictEqual((await source.enqueue(sms)).duplicate, true);
        const lent = {};
        for (let index = 0; index < 3; index++) {
          const { lease } = await source.reserve(LEASE);
          lent[lease.job.id] = [lease.job.name, lease.job.data];
          await source.ack(lease, null);
        }
        assert.deepStrictEqual(lent, {
          [sms.id]: ['sms', sms.data],
          [email.id]: ['mail', email.data],
          sealed: ['push', sealed.data],
        });
      },
    );

    contract('should end a pause of the queue early when resumed', async (source) => {
      await source.enqueue(requestOf('a'));
      await source.pause(START + 60_000);
      assert.deepStrictEqual(await source.reserve(LEASE), { nextAvailableAt: START + 60_000 });
      await source.resume();
      assert.strictEqual((await source.reserve(LEASE)).lease.job.id, 'a');
    });
  });

  describe(`Queue source (${name}, fair)`, () => {
    fair("should let the backlog of one tenant hold no other tenant's jobs", async (source) => {
      for (let index = 0; index < 20; index++) {
        await source.enqueue(
          requestOf(`a${index}`, { tenantId: 'a', enqueuedAt: START + index, availableAt: START }),
        );
      }
      await source.enqueue(
        requestOf('b0', { tenantId: 'b', enqueuedAt: START + 100, availableAt: START }),
      );
      await source.enqueue(requestOf('n0', { enqueuedAt: START + 101, availableAt: START }));
      await source.enqueue(
        requestOf('h0', {
          tenantId: 'a',
          priority: 'high',
          enqueuedAt: START + 102,
          availableAt: START,
        }),
      );
      const order = [];
      for (let index = 0; index < 6; index++) {
        const { lease } = await source.reserve(LEASE);
        order.push(lease.job.id);
        await source.ack(lease, null);
      }
      // A high job first, of any tenant; then the tenants in turn, a tenant of none among them.
      assert.strictEqual(order[0], 'h0');
      assert.ok(order.indexOf('b0') <= 3, order.join());
      assert.ok(order.indexOf('n0') <= 3, order.join());
      assert.deepStrictEqual(
        order.filter((id) => id.startsWith('a')),
        order
          .filter((id) => id.startsWith('a'))
          .toSorted((x, y) => Number(x.slice(1)) - Number(y.slice(1))),
      );
    });
  });
};

module.exports = { LEASE, START, requestOf, sourceContract };
