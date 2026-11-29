// Ported from upyo v0.7.0 (packages/mime/src/dkim/body-hash.test.ts)
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const assert = require('node:assert/strict');
const { describe, it } = require('node:test');
const { createHash } = require('node:crypto');
const { BodyHasher } = require('../../src/mime/dkim/body-hash.js');
// Changed after the port: the body canonicalization and signMessage, which src/
// no longer uses (it hashes a body as it streams), are test references now.
const {
  canonicalizeBodyRelaxed,
  canonicalizeBodySimple,
} = require('../helpers/mime/dkim-reference.js');

describe('BodyHasher', () => {
  it('should give incremental body hashes that match canonicalization at every split', () => {
    const bodies = [
      '',
      '\r\n',
      '\r\n\r\n',
      ' a \t b\t \r\n\r\n',
      'a\r\nb',
      '\r\na\r\n \t\r\n',
      'a\rb\nc\r',
      'a\r\r\nb\t\rc\n d\r\n\r\n',
      ' \t',
      'a' + ' '.repeat(100000) + '\r\n',
      '\r\n \t' + 'a'.repeat(131073) + '\t\r\nb\r\n\r\n',
      ('A'.repeat(76) + '\r\n').repeat(2000),
    ];
    for (const mode of ['simple', 'relaxed']) {
      for (const body of bodies) {
        const bytes = new TextEncoder().encode(body);
        const canonical =
          mode === 'simple' ? canonicalizeBodySimple(body) : canonicalizeBodyRelaxed(body);
        const expected = createHash('sha256').update(canonical).digest('base64');
        for (const width of [1, 2, 3, 57, 65536, 200000]) {
          const hash = new BodyHasher(mode);
          for (let offset = 0; offset < bytes.length; offset += width) {
            hash.update(bytes.subarray(offset, offset + width));
          }
          assert.equal(hash.digest(), expected, `${mode}, width ${width}`);
        }
      }
    }
  });

  it('should preserve pending CR and whitespace at body hash span boundaries', () => {
    const bodies = [
      '\r\n\r\nabc \tdef\t \r\n\r\n',
      ' \tabc\r\r\ndef\n\tghi\r',
      'abc\r\n \t\r\n\r\n',
    ];
    for (const mode of ['simple', 'relaxed']) {
      for (const body of bodies) {
        const bytes = new TextEncoder().encode(body);
        const canonical =
          mode === 'simple' ? canonicalizeBodySimple(body) : canonicalizeBodyRelaxed(body);
        const expected = createHash('sha256').update(canonical).digest('base64');
        for (let first = 0; first <= bytes.length; first++) {
          for (let second = first; second <= bytes.length; second++) {
            const hash = new BodyHasher(mode);
            hash.update(bytes.subarray(0, first));
            hash.update(bytes.subarray(first, second));
            hash.update(bytes.subarray(second));
            assert.equal(hash.digest(), expected, `${mode}: ${first}, ${second}`);
          }
        }
      }
    }
  });
});
