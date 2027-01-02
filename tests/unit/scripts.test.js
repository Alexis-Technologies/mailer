const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const pkg = require('../../package.json');

const ROOT = path.join(__dirname, '../..');

const run = (script, args, env = process.env) =>
  spawnSync(process.execPath, [path.join(ROOT, script), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env,
  });

describe('Scripts', () => {
  it('should measure a subpath on top of the root entry', async () => {
    const { subpathsOf, extrasOf } = require('../../scripts/size.js');
    const subpaths = subpathsOf({
      '.': { types: './index.d.ts', default: './index.js' },
      './smtp': { types: './src/smtp/index.d.ts', default: './src/smtp/index.js' },
      './mime': { types: './src/mime/index.d.ts', default: './src/mime/index.js' },
    });
    assert.deepStrictEqual(
      subpaths.map(({ label, subpath, key }) => [label, subpath, key]),
      [
        ['Smtp (./smtp) on top of the Node entry', './src/smtp/index.js', './smtp'],
        ['Mime (./mime) on top of the Node entry', './src/mime/index.js', './mime'],
      ],
    );
    // A fake measure: a size per subpath in the bundle, over a core of 1000.
    const sizes = { './src/smtp/index.js': 400, './src/mime/index.js': 70 };
    const size = (entry, list) => {
      let total = 1000;
      for (const subpath of list) total += sizes[subpath];
      return { label: entry.label, raw: total * 3, min: total * 2, gzip: total };
    };
    const core = { label: 'core', raw: 3000, min: 2000, gzip: 1000 };
    const extras = await extrasOf(core, size, subpaths);
    assert.deepStrictEqual(
      extras.map(({ gzip, min, raw, key }) => [gzip, min, raw, key]),
      [
        [400, 800, 1200, './smtp'],
        [70, 140, 210, './mime'],
      ],
    );
  });

  it('should give every entry of the exports map a size budget, and only those', () => {
    const { budgetProblems } = require('../../scripts/size.js');
    assert.deepStrictEqual(
      budgetProblems(require('../../scripts/size-budgets.json'), pkg.exports),
      [],
    );
    const exportsMap = { '.': {}, './smtp': {}, './mime': {} };
    assert.deepStrictEqual(budgetProblems({ '.': 8, './smtp': 0, './jmap': 1 }, exportsMap), [
      './mime has no budget',
      './smtp needs a budget of a positive number of kilobytes',
      './jmap has a budget but is not in the exports map',
    ]);
    assert.deepStrictEqual(
      budgetProblems({ '.': '8', './smtp': 1, './mime': Infinity }, exportsMap),
      [
        '. needs a budget of a positive number of kilobytes',
        './mime needs a budget of a positive number of kilobytes',
      ],
    );
  });

  it('should report the entries in size and, with --check, enforce their budgets', (t) => {
    const { SUBPATHS } = require('../../scripts/size.js');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mailer-size-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const write = (name, budgets) => {
      const file = path.join(directory, name);
      fs.writeFileSync(file, JSON.stringify(budgets));
      return file;
    };
    const everyEntry = (limit) => {
      const budgets = {};
      for (const key of Object.keys(pkg.exports)) budgets[key] = limit;
      return budgets;
    };

    const ok = run('scripts/size.js', ['--check', '--budgets', write('ok.json', everyEntry(100))]);
    assert.strictEqual(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /\| Node entry \(index\.js\) \|/);
    for (const { label } of SUBPATHS) assert.ok(ok.stdout.includes(`| ${label} |`), label);

    // Without --check the budgets are not read.
    const report = run('scripts/size.js', ['--budgets', path.join(directory, 'none.json')]);
    assert.strictEqual(report.status, 0, report.stderr);

    const over = run('scripts/size.js', [
      '--check',
      '--budgets',
      write('over.json', everyEntry(0.001)),
    ]);
    assert.strictEqual(over.status, 1);
    assert.match(over.stderr, /Bundle budget exceeded: Node entry/);
    for (const { label } of SUBPATHS) {
      assert.ok(over.stderr.includes(`Bundle budget exceeded: ${label}`), label);
    }

    const { './smtp': smtp, ...missing } = everyEntry(100);
    const unbudgeted = run('scripts/size.js', [
      '--check',
      '--budgets',
      write('missing.json', missing),
    ]);
    assert.strictEqual(unbudgeted.status, 1);
    assert.match(unbudgeted.stderr, /missing\.json: \.\/smtp has no budget/);
    assert.strictEqual(unbudgeted.stdout, '');
  });

  it('should make check-pack want every file of the exports map and nothing else', () => {
    const { packProblems } = require('../../scripts/check-pack.js');
    const manifest = {
      main: 'index.js',
      types: 'index.d.ts',
      exports: {
        '.': { types: './index.d.ts', default: './index.js' },
        './smtp': { types: './src/smtp/index.d.ts', default: './src/smtp/index.js' },
      },
    };
    const complete = [
      'package.json',
      'README.md',
      'CHANGELOG.md',
      'LICENSE',
      'THIRD_PARTY_NOTICES.md',
      'SECURITY.md',
      'index.js',
      'index.d.ts',
      'src/smtp/index.js',
      'src/smtp/index.d.ts',
      'src/smtp/smtp-connection.js',
    ];
    assert.deepStrictEqual(packProblems(complete, manifest), []);
    const lost = new Set(['src/smtp/index.d.ts', 'LICENSE', 'THIRD_PARTY_NOTICES.md']);
    const broken = complete.filter((file) => !lost.has(file));
    broken.push('tests/unit/smtp.test.js', 'docs/index.md', 'scripts/size.js', 'src/smtp/notes.md');
    assert.deepStrictEqual(packProblems(broken, manifest), [
      'LICENSE is missing from the tarball',
      'THIRD_PARTY_NOTICES.md is missing from the tarball',
      'src/smtp/index.d.ts is missing from the tarball',
      'tests/unit/smtp.test.js should not be in the tarball',
      'docs/index.md should not be in the tarball',
      'scripts/size.js should not be in the tarball',
      'src/smtp/notes.md should not be in the tarball',
    ]);
  });

  it('should list the gates of prepublishOnly in CONTRIBUTING, in its order', () => {
    // Before: CONTRIBUTING said prepublishOnly ran no size gate, which it had
    // run since 1.0, with test:runtime and check:pack it did not name.
    const text = fs.readFileSync(path.join(ROOT, 'CONTRIBUTING.md'), 'utf8');
    const section = text.slice(text.indexOf('## Before opening a PR'));
    const start = section.indexOf('```bash\n') + '```bash\n'.length;
    const block = section.slice(start, section.indexOf('\n```', start));
    assert.deepStrictEqual(block.split('\n'), pkg.scripts.prepublishOnly.split(' && '));
  });

  it('should compile the types of every entry of the exports map in check-dts', () => {
    const { typesOf } = require('../../scripts/check-dts.js');
    assert.deepStrictEqual(
      typesOf(pkg.exports),
      Object.values(pkg.exports).map((entry) => entry.types),
    );
    assert.strictEqual(typesOf(pkg.exports)[0], './index.d.ts');
  });

  it('should fail test:stores rather than skip when a store is not given', () => {
    const env = { ...process.env, MONGODB_URL: '', BULLMQ_REDIS_URL: '' };
    const result = spawnSync(process.execPath, [path.join(ROOT, 'scripts/test-stores.js')], {
      cwd: ROOT,
      encoding: 'utf8',
      env,
    });
    assert.strictEqual(result.status, 1);
    assert.match(result.stderr, /needs MONGODB_URL and BULLMQ_REDIS_URL/);
    const half = spawnSync(process.execPath, [path.join(ROOT, 'scripts/test-stores.js')], {
      cwd: ROOT,
      encoding: 'utf8',
      env: { ...env, MONGODB_URL: 'mongodb://localhost:1' },
    });
    assert.strictEqual(half.status, 1);
    assert.match(half.stderr, /needs BULLMQ_REDIS_URL:/);
  });

  it('should hold every channel of a provider to a live run in check-live-runs', (t) => {
    // Before: a run of WhatsApp alone released the Messenger and the Instagram
    // of ./meta, as the runs were kept by provider.
    const { channelsOf, missingRuns } = require('../../scripts/check-live-runs.js');
    assert.deepStrictEqual(channelsOf('meta', ROOT).sort(), ['instagram', 'messenger', 'whatsapp']);
    const providers = [
      { subpath: 'chat', channels: ['slack'] },
      { subpath: 'many', channels: ['sms', 'rcs', 'viber'] },
    ];
    const routes = [
      { id: 'chat-bot', subpath: 'chat', channel: 'slack' },
      { id: 'chat-webhook', subpath: 'chat', channel: 'slack' },
      { id: 'many-sms', subpath: 'many', channel: 'sms' },
      { id: 'many-rcs', subpath: 'many', channel: 'rcs' },
    ];
    const pass = { result: 'pass' };
    assert.deepStrictEqual(
      missingRuns(providers, routes, { 'chat-bot': pass, 'many-sms': pass, 'many-rcs': {} }),
      [
        { subpath: 'chat', missing: ['chat-webhook'] },
        { subpath: 'many', missing: ['many-rcs', 'viber (no route)'] },
      ],
    );
    // An exempt route ships without a run, and lets no other through.
    const exempt = routes.map((route) =>
      route.id === 'many-rcs' ? { ...route, exempt: 'why' } : route,
    );
    assert.deepStrictEqual(missingRuns(providers, exempt, { 'many-sms': pass }), [
      { subpath: 'chat', missing: ['chat-bot', 'chat-webhook'] },
      { subpath: 'many', missing: ['viber (no route)'] },
    ]);

    const { ROUTES } = require('../helpers/e2e/routes.js');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mailer-live-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const file = path.join(directory, 'live-runs.json');
    const all = Object.fromEntries(ROUTES.map((route) => [route.id, pass]));
    fs.writeFileSync(file, JSON.stringify({ ...all, 'meta-instagram': {} }));
    const missing = run('scripts/check-live-runs.js', ['--file', file]);
    assert.strictEqual(missing.status, 1);
    assert.match(missing.stderr, /^ {2}meta: meta-instagram$/m);
    fs.writeFileSync(file, JSON.stringify(all));
    assert.strictEqual(run('scripts/check-live-runs.js', ['--file', file]).status, 0);
  });

  it('should release no route without a live run but seven, and say so in their docs', (t) => {
    const { ROUTES } = require('../helpers/e2e/routes.js');
    const exempt = ROUTES.filter((route) => route.exempt !== undefined);
    assert.deepStrictEqual(
      exempt.map(({ id }) => id),
      ['twilio-rcs', 'sinch', 'rbm', 'viber', 'alphasms-sms', 'alphasms-viber', 'smsclub'],
    );
    const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
    for (const { subpath } of exempt) {
      assert.match(read(`docs/channels/${subpath}.md`), /has not been tested live/);
    }
    const issues = read('docs/guide/known-issues.md');
    assert.match(issues, /RCS through `\.\/twilio` has not been tested/);
    assert.match(issues, /`\.\/sinch` has not been tested live/);
    assert.match(issues, /`\.\/alphasms` has not been tested live/);
    assert.match(issues, /`\.\/smsclub` has not been tested live/);
    assert.match(issues, /`\.\/rbm` has not been tested live/);
    assert.match(issues, /`\.\/viber` has not been tested live/);

    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mailer-live-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const file = path.join(directory, 'live-runs.json');
    const runs = Object.fromEntries(ROUTES.map((route) => [route.id, { result: 'pass' }]));
    for (const { id } of exempt) delete runs[id];
    fs.writeFileSync(file, JSON.stringify(runs));
    const released = run('scripts/check-live-runs.js', ['--file', file]);
    assert.strictEqual(released.status, 0, released.stderr);
    assert.match(released.stdout, /^Released without a live run: twilio-rcs, /m);
    assert.match(released.stdout, /^Released without a live run: sinch, /m);
    assert.match(released.stdout, /^Released without a live run: alphasms-sms, /m);
    assert.match(released.stdout, /^Released without a live run: alphasms-viber, /m);
    assert.match(released.stdout, /^Released without a live run: smsclub, /m);
    assert.match(released.stdout, /^Released without a live run: rbm, /m);
    assert.match(released.stdout, /^Released without a live run: viber, /m);
  });

  it('should have a route of the live runs for every channel of every provider', () => {
    const { channelProvidersOf, channelsOf } = require('../../scripts/check-live-runs.js');
    const { ROUTES } = require('../helpers/e2e/routes.js');
    const providers = channelProvidersOf(pkg, ROOT);
    assert.ok(providers.includes('telegram'));
    assert.ok(providers.includes('apns'));
    assert.ok(!providers.includes('ses'));
    assert.ok(!providers.includes('queue'));
    for (const subpath of providers) {
      const channels = new Set(channelsOf(subpath, ROOT));
      assert.ok(channels.size > 0, subpath);
      const routed = new Set();
      for (const route of ROUTES) if (route.subpath === subpath) routed.add(route.channel);
      assert.deepStrictEqual([...routed].sort(), [...channels].sort(), subpath);
    }
    assert.strictEqual(new Set(ROUTES.map((route) => route.id)).size, ROUTES.length);
  });

  it('should keep the variables of a live run as they are, and print none', (t) => {
    const { envLineOf, onceOf, redact, withVariable } = require('../../scripts/live-run.js');
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'mailer-live-'));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const file = path.join(directory, '.env');
    const { parseEnv } = require('node:util');
    for (const value of [
      '123:AA-b_c',
      'a b#c',
      `{"key":"-----\\n","it's":1}`,
      'https://a/?b=c&d',
    ]) {
      assert.strictEqual(parseEnv(envLineOf('NAME', value)).NAME, value);
    }
    assert.throws(() => envLineOf('NAME', `'"\``), /every kind of quote/);
    const token = `EAA${'x1'.repeat(40)}`;
    assert.strictEqual(onceOf(` ${token}${token}\n`), token);
    assert.strictEqual(onceOf(token), token);
    assert.strictEqual(onceOf('1212'), '1212');
    assert.strictEqual(withVariable('', 'T', 'a'), 'T=a\n');
    assert.strictEqual(withVariable('T=old\nTT=1', 'T', 'new'), 'TT=1\nT=new\n');
    assert.strictEqual(
      redact('POST /bot1:a/x of 1:a', ['T', 'U'], { T: '1:a' }),
      'POST /bot<T>/x of <T>',
    );

    // Without a terminal nothing is asked, and nothing is sent.
    const missing = run('scripts/live-run.js', ['--variables', file, 'telegram'], {
      ...process.env,
      TELEGRAM_BOT_TOKEN: '',
      TELEGRAM_CHAT_ID: '',
    });
    assert.strictEqual(missing.status, 1);
    assert.match(missing.stderr, /TELEGRAM_BOT_TOKEN: the token @BotFather gives/);
    const unknown = run('scripts/live-run.js', ['--variables', file, 'fax']);
    assert.strictEqual(unknown.status, 1);
    assert.match(unknown.stderr, /No route is fax/);
    assert.ok(!fs.existsSync(file));
  });

  it('should list where a provider is in provider-places, changing nothing', () => {
    const { placesOf } = require('../../scripts/provider-places.js');
    const { places, files } = placesOf('smsclub', ROOT);
    assert.ok(files.includes('src/smsclub'));
    assert.ok(places.some((place) => place.file === 'package.json'));
    assert.ok(places.some((place) => place.file === 'scripts/size-budgets.json'));
    assert.ok(places.some((place) => place.file === 'tests/helpers/delivery/channels.js'));
  });
});
