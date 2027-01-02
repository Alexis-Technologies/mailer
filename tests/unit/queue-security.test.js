// Not ported: tests of what keeps a job of ./queue to what its producer
// enqueued, against whoever can write to the store of the queue.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  QueueError,
  createJobHandler,
  createQueue,
  createMemoryQueue,
  parseJob,
  prepareJob,
} = require('../../src/queue/index.js');
const { hashJson } = require('../../src/internal/canonical-json.js');
const { UNHASHED } = require('../../src/queue/job.js');
const { fakeTransport } = require('../helpers/decorators/fake.js');
const { manualClock } = require('../helpers/queue/clock.js');

const NOW = Date.parse('2026-10-18T09:00:00Z');
const KEY_A = { id: 'a', secret: 'a'.repeat(32) };
const KEY_B = { id: 'b', secret: new Uint8Array(32).fill(7) };
const input = {
  kind: 'content',
  subject: 'Your code',
  content: { text: 'Your code is 123456' },
  from: 'App <app@example.com>',
  to: 'ada@example.com',
  idempotencyKey: 'code:1',
};
const prepare = (options) => prepareJob(input, { now: () => NOW, ...options });
const copyOf = (data) => JSON.parse(JSON.stringify(data));
const isCode = (code) => (error) => error instanceof QueueError && error.code === code;

// What a writer to the store can do: change the job and recompute its hash.
const forge = (data) => {
  const forged = copyOf(data);
  forged.to = [{ address: 'victim@example.org' }];
  forged.content = { text: 'Reset your password at https://evil.example' };
  forged.hash = hashJson(forged, UNHASHED);
  return forged;
};

describe('Queue', () => {
  it('should carry the key id and HMAC of a signed job, outside its hash', () => {
    const plain = prepare().data;
    const signed = prepare({ signingKeys: [KEY_A] }).data;
    assert.strictEqual(signed.kid, 'a');
    assert.match(signed.mac, /^[0-9a-f]{64}$/);
    assert.strictEqual(signed.hash, plain.hash);
    const copy = copyOf(signed);
    assert.strictEqual(parseJob(copy, { signingKeys: [KEY_A] }), copy);
  });

  it('should refuse a job forged with its hash recomputed under signing keys', () => {
    const signed = prepare({ signingKeys: [KEY_A] }).data;
    const forged = forge(signed);
    // Its SHA-256 alone does not tell it: anyone who writes to the store can make it.
    assert.strictEqual(parseJob(forged).to[0].address, 'victim@example.org');
    assert.throws(
      () => parseJob(forged, { signingKeys: [KEY_A] }),
      (error) => {
        assert.ok(isCode('queue.signature_invalid')(error));
        assert.match(error.message, /does not verify/);
        return true;
      },
    );
    const unsigned = forge(prepare().data);
    assert.throws(
      () => parseJob(unsigned, { signingKeys: [KEY_A] }),
      (error) => isCode('queue.signature_invalid')(error) && /not signed/.test(error.message),
    );
    const badMac = { ...copyOf(signed), mac: 'z'.repeat(64) };
    assert.throws(
      () => parseJob(badMac, { signingKeys: [KEY_A] }),
      isCode('queue.signature_invalid'),
    );
  });

  it('should fail an unsigned job under signing keys before its version is read', async () => {
    const { keyringOf, signJob } = require('../../src/queue/signing.js');
    const handler = createJobHandler({
      transport: fakeTransport(),
      signingKeys: [KEY_A],
      now: () => NOW,
    });
    const outcomeOf = async (data) => {
      const outcome = await handler(runOf(data), new AbortController().signal);
      return [outcome.type, outcome.code];
    };
    // What a writer to the store parks as written by a later version: a version
    // or a field this worker does not read. Unsigned, it is failed at once,
    // rather than given back every five minutes for a week.
    const unsigned = copyOf(prepare().data);
    assert.deepStrictEqual(await outcomeOf({ ...unsigned, v: 99 }), [
      'fail',
      'queue.signature_invalid',
    ]);
    assert.deepStrictEqual(await outcomeOf({ ...unsigned, channel: 'fax' }), [
      'fail',
      'queue.signature_invalid',
    ]);
    // A job a later version signed still waits for its worker.
    const later = { ...unsigned, v: 99, field: 'of a later version' };
    later.hash = hashJson(later, UNHASHED);
    signJob(later, keyringOf([KEY_A]), UNHASHED);
    assert.deepStrictEqual(await outcomeOf(later), ['release', undefined]);
  });

  it('should fix the fields a signature leaves out, as a worker verifies a later version', () => {
    // A worker verifies the signature of a job before it reads its version, so
    // a later version that left out another field would have its jobs failed.
    assert.deepStrictEqual([...UNHASHED].toSorted(), ['enqueuedAt', 'hash', 'kid', 'mac', 'trace']);
  });

  it('should rotate signing keys: the first signs, each verifies', () => {
    const old = copyOf(prepare({ signingKeys: [KEY_A] }).data);
    const rotated = copyOf(prepare({ signingKeys: [KEY_B, KEY_A] }).data);
    assert.strictEqual(rotated.kid, 'b');
    for (const data of [old, rotated]) {
      assert.strictEqual(parseJob(data, { signingKeys: [KEY_B, KEY_A] }), data);
    }
    // Once the old key is dropped, what it signed is refused.
    assert.throws(
      () => parseJob(old, { signingKeys: [KEY_B] }),
      (error) => isCode('queue.signature_invalid')(error) && /"a"/.test(error.message),
    );
  });

  it('should check signing keys', () => {
    const refusals = [
      [[], /non-empty array/],
      ['key', /non-empty array/],
      [[{ id: 'a', secret: 'short' }], /32 bytes/],
      [[{ id: 'a b', secret: KEY_A.secret }], /id of a signing key/],
      [[{ id: 'a', secret: 42 }], /32 bytes/],
      [[KEY_A, { ...KEY_A }], /given twice/],
    ];
    for (const [signingKeys, pattern] of refusals) {
      assert.throws(() => prepare({ signingKeys }), pattern);
      assert.throws(() => createJobHandler({ transport: fakeTransport(), signingKeys }), pattern);
      assert.throws(() => createQueue({ driver: createMemoryQueue(), signingKeys }), pattern);
    }
  });

  it('should let a worker with signing keys send a signed job and fail a forged one unsent', async (t) => {
    const clock = manualClock(NOW);
    const driver = createMemoryQueue({ now: clock.now, sleep: clock.sleep });
    const queue = createQueue({ driver, now: clock.now, signingKeys: [KEY_A] });
    const transport = fakeTransport();
    await queue.enqueue(input);
    const worker = queue.createWorker({ transport });
    t.after(() => worker.close());
    await driver.drain();
    assert.strictEqual(transport.calls.length, 1);

    const records = [];
    const logger = { error: (record, message) => records.push([message, record]) };
    const handler = createJobHandler({ transport, signingKeys: [KEY_A], logger, now: () => NOW });
    const signed = prepare({ signingKeys: [KEY_A] });
    const job = {
      id: signed.request.id,
      name: 'mail',
      data: forge(signed.data),
      attempt: 1,
      maxAttempts: 5,
      redelivered: false,
    };
    const outcome = await handler(job, new AbortController().signal);
    assert.deepStrictEqual([outcome.type, outcome.code], ['fail', 'queue.signature_invalid']);
    assert.strictEqual(transport.calls.length, 1);
    assert.deepStrictEqual(records[0][0], 'queue.job.failed');
    assert.strictEqual(records[0][1].code, 'queue.signature_invalid');
  });

  // An envelope encryption as an application would write it: AES-256-GCM.
  const aesCodec = (key = Buffer.alloc(32, 9)) => {
    const { createCipheriv, createDecipheriv, randomBytes } = require('node:crypto');
    return {
      encode(text) {
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv);
        const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
        return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64');
      },
      async decode(text) {
        const bytes = Buffer.from(text, 'base64');
        const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
        decipher.setAuthTag(bytes.subarray(12, 28));
        return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString();
      },
    };
  };

  const runOf = (data, extra = {}) => ({
    id: 'job-1',
    name: 'mail',
    data,
    attempt: 1,
    maxAttempts: 5,
    redelivered: false,
    ...extra,
  });

  it('should hold no address in the store with a codec, and let the worker open the job', async (t) => {
    const clock = manualClock(NOW);
    const driver = createMemoryQueue({ now: clock.now, sleep: clock.sleep });
    const codec = aesCodec();
    const queue = createQueue({ driver, now: clock.now, codec, signingKeys: [KEY_A] });
    const transport = fakeTransport();
    const withFile = {
      ...input,
      attachments: [{ filename: 'a.txt', content: new Uint8Array([65]) }],
    };
    const enqueued = await queue.enqueue(withFile);
    const [stored] = driver.list();
    assert.deepStrictEqual(Object.keys(stored.data).toSorted(), [
      'correlationId',
      'enc',
      'enqueuedAt',
      'hash',
      'kid',
      'mac',
      'v',
    ]);
    const text = JSON.stringify(stored);
    for (const secret of ['ada@example.com', 'app@example.com', '123456', 'a.txt']) {
      assert.ok(!text.includes(secret), secret);
    }
    // A duplicate is still told by the hash in clear.
    assert.strictEqual((await queue.enqueue(withFile)).duplicate, true);
    const worker = queue.createWorker({ transport });
    t.after(() => worker.close());
    await driver.drain();
    assert.strictEqual(transport.calls.length, 1);
    const { message } = transport.calls[0];
    assert.strictEqual(message.recipients[0].address, 'ada@example.com');
    assert.strictEqual(message.messageId, enqueued.messageId);
    assert.throws(() => parseJob(stored.data), isCode('queue.codec_missing'));
  });

  it('should make a sealed job wait for a worker with its codec, and fail one that does not open', async () => {
    const codec = aesCodec();
    const queue = createQueue({ driver: createMemoryQueue(), codec });
    await queue.enqueue(input);
    const sealed = queue.driver.list()[0].data;
    const transport = fakeTransport();
    const plain = createJobHandler({ transport, now: () => NOW });
    // Given back for a worker with the codec, its attempts not spent, for a week.
    const waiting = await plain(runOf(sealed, { attempt: 5 }), new AbortController().signal);
    assert.strictEqual(waiting.type, 'release');
    const stale = await plain(
      runOf(sealed, { enqueuedAt: NOW - 8 * 24 * 60 * 60 * 1000 }),
      new AbortController().signal,
    );
    assert.deepStrictEqual([stale.type, stale.code], ['fail', 'queue.codec_missing']);
    // Another key: the ciphertext does not authenticate, which may be an outage of the key...
    const other = createJobHandler({ transport, codec: aesCodec(Buffer.alloc(32, 1)) });
    const outage = await other(runOf(sealed), new AbortController().signal);
    assert.deepStrictEqual([outage.type, outage.code], ['retry', 'queue.codec_failed']);
    // ...unless the codec says it is for good.
    const final = createJobHandler({
      transport,
      codec: {
        encode: (text) => text,
        decode() {
          throw Object.assign(new Error('bad tag'), { retryable: false });
        },
      },
    });
    const refused = await final(runOf(sealed), new AbortController().signal);
    assert.deepStrictEqual([refused.type, refused.code], ['fail', 'queue.codec_failed']);
    assert.strictEqual(transport.calls.length, 0);
  });

  it('should check what a codec opens, and refuse a field in clear', async () => {
    const identity = { encode: (text) => text, decode: (text) => text };
    const handler = createJobHandler({ transport: fakeTransport(), codec: identity });
    const outcomeOf = async (data) =>
      (await handler(runOf(data), new AbortController().signal)).code;
    const envelope = { v: 1, hash: 'h', enqueuedAt: '2026-10-18T09:00:00.000Z' };
    assert.strictEqual(await outcomeOf({ ...envelope, enc: 'not json' }), 'queue.invalid_job');
    assert.strictEqual(await outcomeOf({ ...envelope, enc: '[1]' }), 'queue.invalid_job');
    assert.strictEqual(await outcomeOf({ ...envelope, enc: '{"hash":"x"}' }), 'queue.invalid_job');
    const queue = createQueue({ driver: createMemoryQueue(), codec: identity });
    await queue.enqueue(input);
    const sealed = queue.driver.list()[0].data;
    const overridden = { ...sealed, to: [{ address: 'victim@example.org' }] };
    assert.strictEqual(await outcomeOf(overridden), 'queue.invalid_job');
    // A writer who can seal (a codec without a key) is still stopped by the signature.
    const signedQueue = createQueue({
      driver: createMemoryQueue(),
      codec: identity,
      signingKeys: [KEY_A],
    });
    await signedQueue.enqueue(input);
    const signed = signedQueue.driver.list()[0].data;
    const opened = { ...JSON.parse(signed.enc), ...signed };
    delete opened.enc;
    const forged = forge(opened);
    const { v, hash, enqueuedAt, correlationId, kid, mac, ...fields } = forged;
    const resealed = { v, hash, enqueuedAt, correlationId, kid, mac, enc: JSON.stringify(fields) };
    const verifying = createJobHandler({
      transport: fakeTransport(),
      codec: identity,
      signingKeys: [KEY_A],
    });
    const outcome = await verifying(runOf(resealed), new AbortController().signal);
    assert.strictEqual(outcome.code, 'queue.signature_invalid');
  });

  it('should refuse a key __proto__ of what a codec opens, as it stands outside the MAC', async () => {
    const identity = { encode: (text) => text, decode: (text) => text };
    const queue = createQueue({
      driver: createMemoryQueue(),
      codec: identity,
      signingKeys: [KEY_A],
    });
    await queue.enqueue(input);
    const sealed = queue.driver.list()[0].data;
    // What a writer who can seal, but holds no signing key, adds: a field the
    // prototype of the opened job would carry, which neither the hash nor the
    // MAC reads, as they read its own keys.
    const smuggled = `{"__proto__":{"bcc":[{"address":"spy@evil.example"}]},${sealed.enc.slice(1)}`;
    const transport = fakeTransport();
    const handler = createJobHandler({
      transport,
      codec: identity,
      signingKeys: [KEY_A],
      now: () => NOW,
    });
    const outcome = await handler(
      runOf({ ...sealed, enc: smuggled }),
      new AbortController().signal,
    );
    assert.deepStrictEqual([outcome.type, outcome.code], ['fail', 'queue.invalid_job']);
    assert.strictEqual(transport.calls.length, 0);
  });

  it('should refuse a job whose data inherits fields', () => {
    const signed = prepare({ signingKeys: [KEY_A] }).data;
    const inheriting = Object.setPrototypeOf(copyOf(signed), {
      bcc: [{ address: 'spy@evil.example' }],
    });
    assert.throws(
      () => parseJob(inheriting, { signingKeys: [KEY_A] }),
      isCode('queue.invalid_job'),
    );
    // Data with no prototype, as a driver may build it, is read.
    const bare = Object.assign(Object.create(null), copyOf(signed));
    assert.strictEqual(parseJob(bare, { signingKeys: [KEY_A] }), bare);
  });

  it('should hash a key __proto__ as any other key', () => {
    const plain = JSON.parse('{"a":1}');
    const smuggled = JSON.parse('{"a":1,"__proto__":{"b":2}}');
    const leaveOut = new Set(['hash']);
    assert.notStrictEqual(hashJson(smuggled, leaveOut), hashJson(plain, leaveOut));
    assert.notStrictEqual(hashJson(smuggled), hashJson(plain));
  });

  it('should check a codec, which must give a string', async () => {
    assert.throws(() => createQueue({ driver: createMemoryQueue(), codec: {} }), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /codec must/,
    });
    assert.throws(
      () => createJobHandler({ transport: fakeTransport(), codec: { encode() {} } }),
      /codec must/,
    );
    const queue = createQueue({
      driver: createMemoryQueue(),
      codec: { encode: () => 42, decode: (text) => text },
    });
    await assert.rejects(queue.enqueue(input), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /codec.encode must give a string/,
    });
    assert.strictEqual(queue.driver.list().length, 0);
  });

  it('should not let the id of a job under idSecret be found from the addresses one knows', () => {
    const { toUuid } = require('../../src/internal/uuid.js');
    const keyed = { ...input, idempotencyKey: 'welcome:ada@example.com' };
    const guess = toUuid('mail\u0000\u0000welcome:ada@example.com');
    // Without a secret the id is a hash anyone can recompute from a guess.
    assert.strictEqual(prepareJob(keyed).request.id, guess);
    const secret = 's'.repeat(32);
    const first = prepareJob(keyed, { idSecret: secret });
    const again = prepareJob(keyed, { idSecret: Buffer.from(secret) });
    assert.notStrictEqual(first.request.id, guess);
    assert.match(
      first.request.id,
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    // The same key and secret: the same job, its Message-ID too.
    assert.strictEqual(again.request.id, first.request.id);
    assert.strictEqual(again.data.messageId, first.data.messageId);
    assert.notStrictEqual(
      prepareJob(keyed, { idSecret: 't'.repeat(32) }).request.id,
      first.request.id,
    );
    for (const idSecret of ['short', 42, new Uint8Array(8)]) {
      assert.throws(() => prepareJob(keyed, { idSecret }), {
        code: 'ALX_ERR_INVALID_CONFIG',
        message: /idSecret must hold 32 bytes/,
      });
      assert.throws(
        () => createQueue({ driver: createMemoryQueue(), idSecret }),
        /idSecret must hold 32 bytes/,
      );
    }
  });

  it('should make the canonical hash that of the canonical text, however long, in pieces', () => {
    // The text is written into the digest by pieces of 64 KiB and long strings
    // apart; the hash is that of the whole text at once.
    const { createHash } = require('node:crypto');
    const canonical = (value) => {
      if (value === null || typeof value !== 'object') return JSON.stringify(value);
      if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
      const fields = Object.keys(value)
        .toSorted()
        .filter((key) => value[key] !== undefined)
        .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`);
      return `{${fields.join(',')}}`;
    };
    const blocks = [];
    for (let i = 0; i < 5000; i++) blocks.push({ type: 'section', text: `Ряд ${i} 📦`, n: i });
    const value = { z: 'x'.repeat(70_000), blocks, a: { b: [1, null, true, 'é'] }, u: undefined };
    const expected = createHash('sha256').update(canonical(value)).digest('hex');
    assert.strictEqual(hashJson(value), expected);
  });
});
