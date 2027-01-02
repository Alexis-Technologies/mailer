// Not ported: the codes of the errors mailer throws (ALX_ERR_*) are those the
// declarations list (the unions of codes, such as ErrorCode and
// QueueErrorCode, and the `code` of an error class) and the table of
// docs/guide/errors.md, and those list no other.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { MailerRangeError, MailerTypeError } = require('../../index.js');

const ROOT = path.join(__dirname, '../..');
const QUOTED_CODE = /'(ALX_ERR_[A-Z_]+)'/g;
const CODE = /ALX_ERR_[A-Z_]+/g;
const DEFAULT_CODE = /\{ code = '(ALX_ERR_[A-Z_]+)' \}/g;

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

const declarationFiles = () => {
  const files = [path.join(ROOT, 'index.d.ts')];
  const src = path.join(ROOT, 'src');
  for (const name of fs.readdirSync(src, { recursive: true })) {
    if (name.endsWith('.d.ts')) files.push(path.join(src, name));
  }
  return files;
};

// The codes of the unions of codes (`export type …Code = …;`) and of the
// `readonly code: '…'` of an error class; not those a comment names.
const codesOfDeclarations = () => {
  const codes = new Set();
  for (const file of declarationFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    for (const match of text.matchAll(/export type \w*Code =([^;]*);/g)) {
      for (const code of match[1].match(CODE) ?? []) codes.add(code);
    }
    for (const match of text.matchAll(/readonly code: '(ALX_ERR_[A-Z_]+)'/g)) codes.add(match[1]);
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
  it('should declare every code the source throws, and no other', () => {
    const thrown = codesOfSource();
    assert.ok(thrown.size > 0);
    assert.deepEqual(sorted(codesOfDeclarations()), sorted(thrown));
  });

  it('should keep in ErrorCode the codes of MailerTypeError and MailerRangeError alone', () => {
    // The `code` of the options of a call of either class, or of the super
    // call of a subclass, up to the end of its statement; and the default.
    const call =
      /(?:new Mailer(?:Type|Range)Error|super)\((?:(?!new |;)[\s\S])*?code: '(ALX_ERR_[A-Z_]+)'/g;
    const ofClasses = new Set();
    const src = path.join(ROOT, 'src');
    for (const name of fs.readdirSync(src, { recursive: true })) {
      if (!name.endsWith('.js')) continue;
      const text = fs.readFileSync(path.join(src, name), 'utf8');
      for (const match of text.matchAll(call)) ofClasses.add(match[1]);
      for (const match of text.matchAll(DEFAULT_CODE)) ofClasses.add(match[1]);
    }
    assert.deepEqual(sorted(codesOfUnion()), sorted(ofClasses));
  });

  it('should list in the errors guide every code the source throws, and no other', () => {
    assert.deepEqual(sorted(codesOfGuide()), sorted(codesOfSource()));
  });

  it('should keep the built-in an error extends, with the name of its class and its code', () => {
    const cause = new Error('the cause');
    const typeError = new MailerTypeError('retries is no number.', {
      code: 'ALX_ERR_INVALID_CONFIG',
      cause,
    });
    assert.ok(typeError instanceof TypeError);
    assert.equal(typeError.name, 'MailerTypeError');
    assert.equal(typeError.code, 'ALX_ERR_INVALID_CONFIG');
    assert.equal(typeError.message, 'retries is no number.');
    assert.equal(typeError.cause, cause);
    const rangeError = new MailerRangeError('Too long.', { code: 'ALX_ERR_LIMIT_EXCEEDED' });
    assert.ok(rangeError instanceof RangeError);
    assert.equal(rangeError.name, 'MailerRangeError');
    assert.equal(rangeError.code, 'ALX_ERR_LIMIT_EXCEEDED');
    assert.equal(`${rangeError}`, 'MailerRangeError: Too long.');
  });

  it('should refuse the options of the ported entries with the codes of mailer', async (t) => {
    const config = { name: 'MailerTypeError', code: 'ALX_ERR_INVALID_CONFIG' };
    const { PoolTransport } = require('../../src/pool/index.js');
    const { MailgunTransport } = require('../../src/mailgun/index.js');
    const { JmapTransport } = require('../../src/jmap/index.js');
    const { OpenTelemetryTransport } = require('../../src/otel/index.js');
    const { createBullMQBackoffStrategy } = require('../../src/bullmq/index.js');
    const { SendmailTransport } = require('../../src/sendmail/index.js');
    const { fromUrl } = require('../../src/attachments/index.js');
    const transport = { id: 'base', send: async () => ({ successful: true, messageId: 'm' }) };
    assert.throws(() => new PoolTransport({ transports: [] }), config);
    assert.throws(() => new PoolTransport({ transports: [{ transport, enabled: false }] }), config);
    const weightless = { strategy: 'weighted', transports: [{ transport, weight: 0 }] };
    assert.throws(() => new PoolTransport(weightless), config);
    assert.throws(() => new PoolTransport({ strategy: 'nearest', transports: [{ transport }] }), {
      ...config,
      message: 'Unknown strategy: nearest',
    });
    const mailgun = { apiKey: 'k', domain: 'mg.example.com', region: 'mars' };
    assert.throws(() => new MailgunTransport(mailgun), config);
    const jmap = { sessionUrl: 'https://jmap.example.com/session' };
    assert.throws(() => new JmapTransport(jmap), config);
    assert.throws(() => new OpenTelemetryTransport(transport, { metrics: { enabled: false } }), {
      ...config,
      message: /TracerProvider is required/,
    });
    assert.throws(() => new OpenTelemetryTransport(transport, { tracing: { enabled: false } }), {
      ...config,
      message: /MeterProvider is required/,
    });
    assert.throws(() => createBullMQBackoffStrategy()(1, 'custom', new Error('x'), {}), config);
    const missing = new SendmailTransport({ path: '/nonexistent/sendmail' });
    await assert.rejects(missing.verify(), (error) => {
      assert.strictEqual(error.code, 'ALX_ERR_INVALID_CONFIG');
      assert.ok(error.cause instanceof AggregateError);
      assert.strictEqual(error.cause.errors[0].code, 'ENOENT');
      return true;
    });
    t.mock.method(globalThis, 'fetch', async (url) => {
      const next = `${url}`.endsWith('/a')
        ? 'https://files.example.com/b'
        : 'https://files.example.com/a';
      return new Response(null, { status: 302, headers: { location: next } });
    });
    const attachment = fromUrl('https://files.example.com/a', {
      maxRedirects: 2,
      allowUrl: () => true,
    });
    await assert.rejects(attachment, {
      name: 'MailerRangeError',
      code: 'ALX_ERR_LIMIT_EXCEEDED',
      message: 'More than 2 redirects.',
    });
  });

  it('should take the code ALX_ERR_INVALID_ARGUMENT when none is given', () => {
    assert.equal(new MailerTypeError('No code.').code, 'ALX_ERR_INVALID_ARGUMENT');
    assert.equal(new MailerRangeError('No code.', {}).code, 'ALX_ERR_INVALID_ARGUMENT');
  });

  it('should set a cause only when one is given', () => {
    assert.equal(Object.hasOwn(new MailerTypeError('No cause.'), 'cause'), false);
    const options = { code: 'ALX_ERR_LIMIT_EXCEEDED' };
    assert.equal(Object.hasOwn(new MailerRangeError('No cause.', options), 'cause'), false);
    assert.equal(new MailerRangeError('A cause.', { cause: null }).cause, null);
  });
});
