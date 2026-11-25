// Not ported: the codes of the errors mailer throws for input it refuses
// (ALX_ERR_*) are those the union ErrorCode of index.d.ts and the table of
// docs/guide/errors.md list, and they list no other.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { MailerRangeError, MailerTypeError } = require('../../index.js');

const ROOT = path.join(__dirname, '../..');
const QUOTED_CODE = /'(ALX_ERR_[A-Z_]+)'/g;
const CODE = /ALX_ERR_[A-Z_]+/g;

const codesOfSource = () => {
  const codes = new Set();
  const src = path.join(ROOT, 'src');
  for (const name of fs.readdirSync(src, { recursive: true })) {
    if (!name.endsWith('.js')) continue;
    const text = fs.readFileSync(path.join(src, name), 'utf8');
    for (const match of text.matchAll(QUOTED_CODE)) codes.add(match[1]);
  }
  return codes;
};

const codesOfUnion = () => {
  const text = fs.readFileSync(path.join(ROOT, 'index.d.ts'), 'utf8');
  const start = text.indexOf('export type ErrorCode =');
  const union = text.slice(start, text.indexOf(';', start));
  return new Set(union.match(CODE));
};

const codesOfGuide = () => {
  const guide = fs.readFileSync(path.join(ROOT, 'docs/guide/errors.md'), 'utf8');
  const table = guide.slice(
    guide.indexOf('<!-- error-codes:start -->'),
    guide.indexOf('<!-- error-codes:end -->'),
  );
  const codes = new Set();
  for (const match of table.matchAll(/^\| `(ALX_ERR_[A-Z_]+)` \|/gm)) codes.add(match[1]);
  return codes;
};

const sorted = (codes) => [...codes].sort();

describe('Error codes', () => {
  it('should declare in ErrorCode every code the source throws, and no other', () => {
    const thrown = codesOfSource();
    assert.ok(thrown.size > 0);
    assert.deepEqual(sorted(codesOfUnion()), sorted(thrown));
  });

  it('should list in the errors guide every code the source throws, and no other', () => {
    assert.deepEqual(sorted(codesOfGuide()), sorted(codesOfSource()));
  });

  it('should keep the built-in an error extends, with the name of its class and its code', () => {
    const cause = new Error('the cause');
    const typeError = new MailerTypeError('ALX_ERR_INVALID_CONFIG', 'retries is no number.', {
      cause,
    });
    assert.ok(typeError instanceof TypeError);
    assert.equal(typeError.name, 'MailerTypeError');
    assert.equal(typeError.code, 'ALX_ERR_INVALID_CONFIG');
    assert.equal(typeError.message, 'retries is no number.');
    assert.equal(typeError.cause, cause);
    const rangeError = new MailerRangeError('ALX_ERR_LIMIT_EXCEEDED', 'Too long.');
    assert.ok(rangeError instanceof RangeError);
    assert.equal(rangeError.name, 'MailerRangeError');
    assert.equal(rangeError.code, 'ALX_ERR_LIMIT_EXCEEDED');
    assert.equal(`${rangeError}`, 'MailerRangeError: Too long.');
  });
});
