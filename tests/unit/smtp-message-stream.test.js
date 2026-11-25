// Ported from upyo v0.7.0 (packages/smtp/src/message-stream.test.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { Buffer } = require('node:buffer');
const { createMessage } = require('../../src/core/message.js');
const { prepareMessage } = require('../../src/smtp/message-converter.js');
const {
  prepareMessageStream,
  SmtpAttachmentReplayError,
} = require('../../src/smtp/message-stream.js');
// Changed after the port: the body canonicalization and signMessage, which src/
// no longer uses (it hashes a body as it streams), are test references now.
const { signMessage } = require('../helpers/mime/dkim-reference.js');
const {
  TEST_DKIM_ED25519_PRIVATE_KEY,
  TEST_DKIM_PRIVATE_KEY,
} = require('../helpers/smtp/dkim-test-keys.js');

const collect = async (source, signal) => {
  const chunks = [];
  for await (const chunk of source) {
    signal?.throwIfAborted();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
};

describe('SMTP message streams', () => {
  for (const algorithm of ['rsa-sha256', 'ed25519-sha256']) {
    for (const canonicalization of [
      'simple/simple',
      'relaxed/simple',
      'simple/relaxed',
      'relaxed/relaxed',
    ]) {
      it(`should match the shared buffered signer with streamed ${algorithm} ${canonicalization}`, async () => {
        let reads = 0;
        const dkim = {
          bodyMode: 'streaming',
          signatures: [
            {
              algorithm,
              canonicalization,
              selector: 'test',
              signingDomain: 'example.com',
              privateKey:
                algorithm === 'rsa-sha256' ? TEST_DKIM_PRIVATE_KEY : TEST_DKIM_ED25519_PRIVATE_KEY,
            },
          ],
        };
        const plan = prepareMessage(
          createMessage({
            from: 'from@example.com',
            to: 'to@example.com',
            subject: 'Test',
            content: { text: 'Test' },
            attachments: {
              filename: 'a.bin',
              inline: false,
              contentType: 'application/octet-stream',
              contentId: 'a',
              content: async function* () {
                reads++;
                yield new Uint8Array([1, 2]);
                yield new Uint8Array([3, 4]);
              },
            },
          }),
          dkim,
        );
        const prepared = await prepareMessageStream(
          plan,
          () => {},
          () => {},
        );
        assert.equal(reads, 1);
        const raw = await collect(prepared.read());
        assert.equal(reads, 2);
        assert.equal(Buffer.byteLength(raw), prepared.size);
        const unsigned = raw.slice(raw.indexOf('\r\n') + 2);
        const signature = await signMessage(unsigned, dkim.signatures[0]);
        assert.equal(raw, `${signature.headerName}: ${signature.signature}\r\n${unsigned}`);
        const buffered = await prepareMessageStream(
          { ...plan, dkim: { ...dkim, bodyMode: 'buffered' } },
          () => {},
          () => {},
        );
        assert.equal(reads, 3);
        assert.equal(await collect(buffered.read()), raw);
        assert.equal(reads, 3);
      });
    }
  }

  it('should reject different replay bytes even after unsigned signing fallback', async () => {
    let reads = 0;
    const plan = prepareMessage(
      createMessage({
        from: 'from@example.com',
        to: 'to@example.com',
        subject: 'Test',
        content: { text: 'Test' },
        attachments: {
          filename: 'a',
          inline: false,
          contentType: 'application/octet-stream',
          contentId: 'a',
          content: async function* () {
            yield new Uint8Array([++reads]);
          },
        },
      }),
      {
        bodyMode: 'streaming',
        onSigningFailure: 'send-unsigned',
        signatures: [
          {
            selector: 'test',
            signingDomain: 'example.com',
            privateKey: 'invalid',
          },
        ],
      },
    );
    const prepared = await prepareMessageStream(
      plan,
      () => {},
      () => {},
    );
    await assert.rejects(collect(prepared.read()), SmtpAttachmentReplayError);
  });

  it('should share two source reads among multiple signatures and preserve prior signatures on failure', async () => {
    let reads = 0;
    const signature = {
      selector: 'test',
      signingDomain: 'example.com',
      privateKey: TEST_DKIM_PRIVATE_KEY,
    };
    const plan = prepareMessage(
      createMessage({
        from: 'from@example.com',
        to: 'to@example.com',
        subject: 'Test',
        content: { text: 'Test' },
        attachments: {
          filename: 'a',
          inline: false,
          contentType: 'application/octet-stream',
          contentId: 'a',
          content: async function* () {
            reads++;
            yield new Uint8Array([1]);
          },
        },
      }),
      {
        bodyMode: 'streaming',
        onSigningFailure: 'send-unsigned',
        signatures: [
          signature,
          {
            ...signature,
            canonicalization: 'simple/simple',
            headerFields: ['from', 'dkim-signature'],
          },
          { ...signature, privateKey: 'invalid' },
        ],
      },
    );
    const prepared = await prepareMessageStream(
      plan,
      () => {},
      () => {},
    );
    const raw = await collect(prepared.read());
    assert.equal(raw.match(/^DKIM-Signature:/gm)?.length, 2);
    assert.equal(reads, 2);
  });

  const CALENDAR_REQUEST =
    [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'METHOD:REQUEST',
      'BEGIN:VEVENT',
      'UID:1@example.com',
      'SUMMARY:점심 식사',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n') + '\r\n';

  for (const bodyMode of ['buffered', 'streaming']) {
    it(`should replay a calendar body identically under ${bodyMode} DKIM`, async () => {
      const dkim = {
        bodyMode,
        signatures: [
          {
            algorithm: 'rsa-sha256',
            canonicalization: 'relaxed/relaxed',
            selector: 'test',
            signingDomain: 'example.com',
            privateKey: TEST_DKIM_PRIVATE_KEY,
          },
        ],
      };
      const plan = prepareMessage(
        createMessage({
          from: 'from@example.com',
          to: 'to@example.com',
          subject: 'Lunch',
          content: { text: 'Lunch on Wednesday.' },
          calendar: { method: 'REQUEST', content: CALENDAR_REQUEST },
        }),
        dkim,
      );

      const first = await collect(plan.body());
      const second = await collect(plan.body());

      assert.equal(first, second);
      assert.ok(first.includes('method=REQUEST'));
      assert.equal(
        Buffer.from(
          first
            .slice(first.indexOf('\r\n\r\n', first.indexOf('text/calendar')) + 4)
            .split('\r\n\r\n')[0]
            .replace(/\r\n/g, ''),
          'base64',
        ).toString('utf8'),
        CALENDAR_REQUEST,
      );

      // The signed stream is produced from the very same bytes.
      const prepared = await prepareMessageStream(
        plan,
        () => {},
        () => {},
      );
      const signed = await collect(prepared.read());
      assert.ok(signed.includes('method=REQUEST'));
      assert.ok(signed.includes('DKIM-Signature:'));
    });
  }

  it('should count the encoded calendar body in size()', async () => {
    const plan = prepareMessage(
      createMessage({
        from: 'from@example.com',
        to: 'to@example.com',
        subject: 'Lunch',
        content: { text: 'Lunch on Wednesday.' },
        calendar: { method: 'REQUEST', content: CALENDAR_REQUEST },
      }),
    );

    const size = await plan.size();
    const emitted = Buffer.byteLength(plan.headers) + Buffer.byteLength(await collect(plan.body()));

    assert.equal(size, emitted);
  });
});
