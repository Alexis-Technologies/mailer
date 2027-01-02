// Every file the package ships says where it comes from: the attribution header
// of the project it is a port of (upyo for most of the transport; nodemailer,
// unemail and sently for the features of 1.1; the libraries of the channels
// for 2.0; the notices are in THIRD_PARTY_NOTICES.md), or that it is not ported (src/CLAUDE.md,
// "Code ported from upyo", "Code ported from nodemailer, unemail and sently"
// and "Code ported for the channels").
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '../..');

// The path a header names: a source file, or for a d.ts, whose types come from
// several files, a directory.
const UPYO_FILE = 'packages\\/[a-z-]+\\/src\\/[\\w./-]+\\.ts';
const UPYO_TYPES = 'packages\\/[a-z-]+\\/src(?:\\/[\\w./-]+)?';
const SRC_FILE = 'src\\/[\\w./-]+\\.ts';
const SRC_TYPES = 'src(?:\\/[\\w./-]+)?';
// A source in JavaScript: a file of `lib/`, or at the root of the package.
const JS_FILE = '[\\w./-]+\\.js';
const JS_TYPES = 'lib(?:\\/[\\w./-]+)?';

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A library of the channels.
const channelSource = ({ name, url, version, holder, file = SRC_FILE, types = SRC_TYPES }) => ({
  name,
  version,
  notice: `// ${url} — MIT, Copyright ${holder}`,
  file,
  types,
});

const SOURCES = [
  {
    name: 'upyo',
    version: '0.7.0',
    notice: '// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee',
    file: UPYO_FILE,
    types: UPYO_TYPES,
  },
  {
    name: 'nodemailer',
    version: '10.0.16',
    notice:
      '// https://github.com/nodemailer/nodemailer — MIT-0, Copyright 2011-2023 Andris Reinman',
    file: SRC_FILE,
    types: SRC_TYPES,
  },
  {
    name: 'unemail',
    version: '0.7.0',
    notice: '// https://github.com/productdevbook/unemail — MIT, Copyright 2025 Wind',
    file: SRC_FILE,
    types: SRC_TYPES,
  },
  {
    name: 'sently',
    version: '1.2.2',
    notice: '// https://github.com/omqkhafi/sently — MIT, Copyright 2026 sendx contributors',
    file: SRC_FILE,
    types: SRC_TYPES,
  },
  ...[
    {
      name: '@thinwrap/notifications',
      url: 'https://github.com/thinwrap/notifications-ts',
      version: '1.2.0',
      holder: '2026 Dmitry Polyanovsky & contributors',
    },
    {
      name: 'node-telegram-bot-api',
      url: 'https://github.com/yagop/node-telegram-bot-api',
      version: '2.1.0',
      holder: '2019 Yago',
    },
    {
      name: 'http_ece',
      url: 'https://github.com/web-push-libs/encrypted-content-encoding',
      version: '1.2.1',
      holder: '2015 Martin Thomson',
      file: JS_FILE,
      types: JS_TYPES,
    },
    {
      name: 'message-segment-calculator',
      url: 'https://github.com/TwilioDevEd/message-segment-calculator',
      version: '1.3.0',
      holder: '2021 Twilio Inc',
    },
    {
      name: 'split-sms',
      url: 'https://github.com/Codesleuth/split-sms',
      version: '0.1.7',
      holder: '2014 David Wood',
      file: JS_FILE,
      types: JS_TYPES,
    },
    {
      name: '@parse/node-apn',
      url: 'https://github.com/parse-community/node-apn',
      version: '8.1.1',
      holder: '2010 Andrew Naylor, Parse Platform',
      file: JS_FILE,
      types: JS_TYPES,
    },
  ].map(channelSource),
];

// The header lines that name a source: the first line of a port (`Ported
// from`, or `Types ported from` in a d.ts), and `Also ported from` for a
// second source further down.
const patternsOf = (source) => {
  const prefix = `${escape(source.name)} v${escape(source.version)} \\(`;
  return {
    ported: new RegExp(`^\\/\\/ Ported from ${prefix}${source.file}[),]`),
    types: new RegExp(`^\\/\\/ Types ported from ${prefix}${source.types}[),]`),
    also: new RegExp(`^\\/\\/ Also ported from ${prefix}(?:${source.file}|${source.types})[),]`),
  };
};

const PATTERNS = SOURCES.map((source) => ({ source, ...patternsOf(source) }));
const NOT_PORTED = '// Not ported: ';

// The sections of THIRD_PARTY_NOTICES.md by the URL of their project.
const noticeSections = () => {
  const notices = fs.readFileSync(path.join(ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
  const [, ...sections] = notices.split(/^## /m);
  return new Map(sections.map((section) => [/^Repository: (\S+)$/m.exec(section)[1], section]));
};

const shippedFiles = () => {
  const files = ['index.d.ts'];
  const walk = (directory) => {
    for (const entry of fs.readdirSync(path.join(ROOT, directory), { withFileTypes: true })) {
      const relative = path.posix.join(directory, entry.name);
      if (entry.isDirectory()) walk(relative);
      else if (relative.endsWith('.js') || relative.endsWith('.d.ts')) files.push(relative);
    }
  };
  walk('src');
  return files;
};

// The comment lines a file starts with.
const headerOf = (text) => {
  const lines = [];
  for (const line of text.split('\n')) {
    if (!line.startsWith('//')) break;
    lines.push(line);
  }
  return lines;
};

const problemOf = (file, text) => {
  const header = headerOf(text);
  if (header.length === 0) return `${file} has no header`;
  if (header[0].startsWith(NOT_PORTED)) return undefined;
  const first = file.endsWith('.d.ts') ? 'types' : 'ported';
  const named = PATTERNS.filter(
    (pattern) =>
      pattern[first].test(header[0]) || header.slice(1).some((line) => pattern.also.test(line)),
  );
  if (!PATTERNS.some((pattern) => pattern[first].test(header[0]))) {
    return `${file} starts with neither a ported header nor "${NOT_PORTED.trim()}"`;
  }
  for (const { source } of named) {
    if (!header.includes(source.notice)) {
      return `${file} has the ${source.name} header without its notice`;
    }
  }
  return undefined;
};

describe('Attribution', () => {
  it('should find in every shipped file a ported header or a line that says it is not ported', () => {
    // The root index.js is a one-line shim over src/index.js.
    const problems = [];
    for (const file of shippedFiles()) {
      const problem = problemOf(file, fs.readFileSync(path.join(ROOT, file), 'utf8'));
      if (problem !== undefined) problems.push(problem);
    }
    assert.deepStrictEqual(problems, []);
  });

  it('should refuse a file without a header or without the notice', () => {
    const upyo = SOURCES[0];
    const notice = `${upyo.notice}\n`;
    const ported = '// Ported from upyo v0.7.0 (packages/smtp/src/smtp-connection.ts)\n';
    assert.strictEqual(problemOf('src/a.js', `${ported}${notice}code`), undefined);
    assert.strictEqual(problemOf('src/a.js', `${NOT_PORTED}a helper.\ncode`), undefined);
    assert.strictEqual(
      problemOf('src/a.d.ts', `// Types ported from upyo v0.7.0 (packages/smtp/src)\n${notice}`),
      undefined,
    );
    assert.strictEqual(problemOf('src/a.js', 'const a = 1;'), 'src/a.js has no header');
    assert.strictEqual(
      problemOf('src/a.js', `${ported}code`),
      'src/a.js has the upyo header without its notice',
    );
    assert.match(problemOf('src/a.js', '// Some code.\ncode'), /starts with neither/);
    assert.match(problemOf('src/a.d.ts', `${ported}${notice}`), /starts with neither/);
    // The marker of upyo's port alone is no longer enough.
    assert.match(
      problemOf('src/a.js', '// Not ported from upyo: a helper.\n'),
      /starts with neither/,
    );
  });

  it('should give every source its own header, version and notice', () => {
    const nodemailer = '// Ported from nodemailer v10.0.16 (src/sendmail-transport/index.ts)\n';
    const unemail = '// Ported from unemail v0.7.0 (src/middleware/rate-limit.ts)\n';
    const sently = '// Ported from sently v1.2.2 (src/webhooks/resend.ts)\n';
    const [, nodemailerSource, unemailSource, sentlySource] = SOURCES;
    assert.strictEqual(
      problemOf('src/a.js', `${nodemailer}${nodemailerSource.notice}\ncode`),
      undefined,
    );
    assert.strictEqual(problemOf('src/a.js', `${unemail}${unemailSource.notice}\n`), undefined);
    assert.strictEqual(problemOf('src/a.js', `${sently}${sentlySource.notice}\n`), undefined);
    assert.strictEqual(
      problemOf(
        'src/a.d.ts',
        `// Types ported from unemail v0.7.0 (src/drivers)\n${unemailSource.notice}\n`,
      ),
      undefined,
    );
    // Another version, or another source's notice, is refused.
    assert.match(
      problemOf('src/a.js', `// Ported from unemail v0.6.0 (src/a.ts)\n${unemailSource.notice}\n`),
      /starts with neither/,
    );
    assert.strictEqual(
      problemOf('src/a.js', `${unemail}${sentlySource.notice}\n`),
      'src/a.js has the unemail header without its notice',
    );
  });

  it('should need a notice of its own for a second source', () => {
    const [, , unemail, sently] = SOURCES;
    const header = [
      '// Ported from unemail v0.7.0 (src/drivers/postmark.ts)',
      unemail.notice,
      '// Also ported from sently v1.2.2 (src/transports/postmark.ts)',
    ];
    assert.strictEqual(
      problemOf('src/a.js', `${header.join('\n')}\n${sently.notice}\ncode`),
      undefined,
    );
    assert.strictEqual(
      problemOf('src/a.js', `${header.join('\n')}\ncode`),
      'src/a.js has the sently header without its notice',
    );
  });

  it('should find the headers of the libraries of the channels', () => {
    const sourceNamed = (name) => SOURCES.find((source) => source.name === name);
    const thinwrap = sourceNamed('@thinwrap/notifications');
    const ece = sourceNamed('http_ece');
    const connector = 'src/providers/twilio/twilio.connector.ts';
    assert.strictEqual(
      problemOf(
        'src/a.js',
        `// Ported from @thinwrap/notifications v1.2.0 (${connector})\n${thinwrap.notice}\n`,
      ),
      undefined,
    );
    assert.strictEqual(
      problemOf(
        'src/a.d.ts',
        `// Types ported from @thinwrap/notifications v1.2.0 (src/providers)\n${thinwrap.notice}\n`,
      ),
      undefined,
    );
    // A source in JavaScript names a file of its own layout.
    assert.strictEqual(
      problemOf('src/a.js', `// Ported from http_ece v1.2.1 (ece.js)\n${ece.notice}\n`),
      undefined,
    );
    // The name of a scope is matched as written, not as a pattern.
    assert.match(
      problemOf('src/a.js', `// Ported from @thinwrapXnotifications v1.2.0 (${connector})\n`),
      /starts with neither/,
    );
    assert.strictEqual(
      problemOf('src/a.js', `// Ported from http_ece v1.2.1 (ece.js)\n${thinwrap.notice}\n`),
      'src/a.js has the http_ece header without its notice',
    );
  });

  it('should hold in LICENSE the license of this package alone', () => {
    const license = fs.readFileSync(path.join(ROOT, 'LICENSE'), 'utf8');
    assert.deepStrictEqual(license.match(/^Copyright .*$/gm), [
      'Copyright (c) 2026 Alexis Technologies',
    ]);
  });

  it('should find the notice of every source in THIRD_PARTY_NOTICES.md, and of no other', () => {
    const sections = noticeSections();
    assert.strictEqual(sections.size, SOURCES.length);
    for (const { name, version, notice } of SOURCES) {
      const [, url, holder] = /^\/\/ (\S+) — [^,]+, Copyright (.*)$/.exec(notice);
      const section = sections.get(url);
      assert.ok(section?.toLowerCase().startsWith(`${name} ${version}\n`), name);
      // The first of the holders, as a license may name each in a line.
      assert.ok(section.includes(holder.split(', ')[0]), `${name}: ${holder}`);
      assert.match(section, /> Permission is hereby granted, free of charge/, name);
    }
  });

  it('should find in THIRD_PARTY_NOTICES.md the directories each source is in', () => {
    // A source no shipped file names any more leaves the notices and SOURCES.
    const named = new Map(SOURCES.map((source) => [source, new Set()]));
    for (const file of shippedFiles()) {
      const header = headerOf(fs.readFileSync(path.join(ROOT, file), 'utf8'));
      const place = file.includes('/') ? path.posix.dirname(file) : file;
      for (const { source, ported, types, also } of PATTERNS) {
        if (header.some((line) => ported.test(line) || types.test(line) || also.test(line))) {
          named.get(source).add(place);
        }
      }
    }
    const sections = noticeSections();
    for (const [source, places] of named) {
      const [, url] = /^\/\/ (\S+) /.exec(source.notice);
      const [told] = /^In `[^]*?`\.$/m.exec(sections.get(url));
      const listed = [...told.matchAll(/`([^`]+)`/g)].map(([, place]) => place);
      assert.deepStrictEqual(listed, [...places].sort(), source.name);
    }
  });
});
