/**
 * Runs routes of tests/e2e/channels.e2e.test.js on a real account and records
 * those that passed in tests/e2e/live-runs.json, which the release is held to
 * (scripts/check-live-runs.js). The variables of a route are read from the
 * environment and from .env.e2e, which git ignores; in a terminal, one that is
 * missing is asked for, unseen, and kept there. Their values are never printed.
 *
 * Usage: pnpm test:live                  the routes, and which have passed
 *        pnpm test:live <route|subpath>  runs a route, or each of a provider
 *        --variables <file>              in place of .env.e2e
 *        --file <live-runs.json>         in place of tests/e2e/live-runs.json
 */

const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { Writable } = require('node:stream');
const { run } = require('node:test');
const { parseArgs } = require('node:util');
const pkg = require('../package.json');
const { ROUTES } = require('../tests/helpers/e2e/routes.js');
const { LIVE_RUNS, readRuns } = require('./check-live-runs.js');

const ROOT = path.join(__dirname, '..');
const SUITE = path.join(ROOT, 'tests', 'e2e', 'channels.e2e.test.js');

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

/**
 * A line of an env file `process.loadEnvFile` reads back as the value.
 *
 * @param name The name of the variable.
 * @param value Its value.
 * @returns The line, without its end.
 */
const envLineOf = (name, value) => {
  if (/^[\w.:/+@=-]*$/.test(value)) return `${name}=${value}`;
  for (const quote of ["'", '`', '"']) {
    if (!value.includes(quote)) return `${name}=${quote}${value}${quote}`;
  }
  throw new Error(`The value of ${name} has every kind of quote: set it in the environment.`);
};

/**
 * A text without the values of some variables, each replaced by its name.
 *
 * @param text The text.
 * @param names The variables.
 * @param env The environment they are in.
 * @returns The text.
 */
const redact = (text, names, env) => {
  let redacted = text;
  for (const name of names) {
    if (env[name]) redacted = redacted.replaceAll(env[name], `<${name}>`);
  }
  return redacted;
};

/**
 * The text of an env file with a value of a variable, in place of the one it
 * had: a token that ran out is not kept.
 *
 * @param text The text of the file.
 * @param name The name of the variable.
 * @param value Its value.
 * @returns The text.
 */
const withVariable = (text, name, value) => {
  const lines = text.split('\n').filter((line) => line !== '' && !line.startsWith(`${name}=`));
  return `${[...lines, envLineOf(name, value)].join('\n')}\n`;
};

const saveVariables = (file, values) => {
  let text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  for (const [name, value] of Object.entries(values)) {
    text = withVariable(text, name, value);
    process.env[name] = value;
  }
  fs.writeFileSync(file, text, { mode: 0o600 });
};

/**
 * A value as it was meant: one pasted unseen is easily pasted twice.
 *
 * @param text What was given.
 * @returns The value, once.
 */
const onceOf = (text) => {
  const value = text.trim();
  const half = value.slice(0, value.length / 2);
  return half.length > 30 && value === half + half ? half : value;
};

// Asks for a value without writing it on the screen, but that it came.
const ask = (question) =>
  new Promise((resolve) => {
    let isTold = false;
    const output = new Writable({
      write: (chunk, encoding, callback) => {
        if (!isTold && reader.line.length > 0) {
          isTold = true;
          process.stdout.write('[got it, not shown: press Enter]');
        }
        callback();
      },
    });
    const reader = readline.createInterface({ input: process.stdin, output, terminal: true });
    reader.on('SIGINT', () => process.exit(130));
    process.stdout.write(question);
    reader.question('', (answer) => {
      reader.close();
      process.stdout.write('\n');
      resolve(onceOf(answer));
    });
  });

// The variables of a route: those of the environment that still serve, those a
// person is asked for, and those the route finds itself.
const completeVariables = async (route, file) => {
  const found = route.found ?? [];
  for (const name of (await route.stale?.()) ?? []) delete process.env[name];
  const isMissing = (name) => !process.env[name];
  const wanted = route.needs.filter((name) => isMissing(name) && !found.includes(name));
  if (wanted.length > 0 && !process.stdin.isTTY) {
    const lines = wanted.map((name) => `  ${name}: ${route.help?.[name] ?? 'see its route'}`);
    throw new Error(`${path.relative(ROOT, file)} misses:\n${lines.join('\n')}`);
  }
  if (wanted.length > 0 && route.intro !== undefined) console.log(route.intro);
  for (const name of wanted) {
    const value = await ask(`${name} (${route.help?.[name] ?? 'see its route'}): `);
    if (value === '') throw new Error(`${name} is needed.`);
    saveVariables(file, { [name]: value });
  }
  if (route.discover !== undefined && found.some(isMissing)) {
    const confirm = process.stdin.isTTY ? ask : undefined;
    const values = await route.discover((text) => console.log(text), confirm);
    const news = Object.entries(values).filter(([name]) => isMissing(name));
    if (news.length === 0) return;
    saveVariables(file, Object.fromEntries(news));
    console.log(`Found ${news.map(([name]) => name).join(', ')}.`);
  }
};

// What failed, in a line: the message of an assertion without the diff Node
// draws under it, and the two values it compared.
const failureOf = (error) => {
  const failure = error?.cause ?? error;
  // An error of a class of its own may reach this process without its message.
  const told = failure?.message ?? error?.message ?? failure;
  const [message] = String(told).split('\n', 1);
  const isComparison =
    failure?.code === 'ERR_ASSERTION' && Object(failure.actual) !== failure.actual;
  if (!isComparison) return message;
  return `${message} (${failure.actual}, not ${failure.expected})`;
};

// Runs the suite of one route in a process of its own, telling each test.
const runRoute = async (route) => {
  process.env.E2E_ROUTE = route.id;
  const secrets = Object.keys(process.env).filter((name) => /TOKEN|SECRET|KEY|URL|SID/.test(name));
  const names = [...new Set([...route.needs, ...secrets])];
  const tally = { passed: 0, failed: 0, skipped: 0 };
  for await (const { type, data } of run({ files: [SUITE], concurrency: false })) {
    if (type !== 'test:pass' && type !== 'test:fail') continue;
    if (data.details?.type === 'suite' && type === 'test:pass') continue;
    if (type === 'test:fail') {
      // A suite fails for its tests, each told already.
      if (data.details?.type === 'suite') continue;
      tally.failed++;
      const told = redact(failureOf(data.details?.error), names, process.env);
      console.log(`  ✖ ${data.name}\n      ${told}`);
    } else if (data.skip !== undefined && data.skip !== false) {
      tally.skipped++;
      console.log(`  - ${data.name}: ${data.skip}`);
    } else {
      tally.passed++;
      console.log(`  ✔ ${data.name}`);
    }
  }
  return tally;
};

const record = (file, route, tally) => {
  const runs = readRuns(file);
  if (tally.failed > 0 || tally.passed === 0) {
    // A run that fails takes back the one that passed before it.
    delete runs[route.id];
  } else if (git('status', '--porcelain', '--', 'src', 'index.js') !== '') {
    console.log('Not recorded: src/ has changes no commit holds.');
    return;
  } else {
    runs[route.id] = {
      result: 'pass',
      date: new Date().toISOString().slice(0, 10),
      version: pkg.version,
      commit: git('rev-parse', '--short', 'HEAD'),
      tests: tally.passed,
    };
  }
  const sorted = Object.fromEntries(Object.entries(runs).sort(([a], [b]) => (a < b ? -1 : 1)));
  fs.writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
};

const list = (file) => {
  const runs = readRuns(file);
  for (const { id, channel, exempt } of ROUTES) {
    const last = runs[id];
    const missing = exempt === undefined ? '· not run' : '· not run, exempt';
    const state = last?.result === 'pass' ? `✔ ${last.date}, ${last.tests} tests` : missing;
    console.log(`${id.padEnd(22)}${channel.padEnd(13)}${state}`);
  }
};

const main = async () => {
  const { values, positionals } = parseArgs({
    options: {
      // Not --env-file, which Node reads itself wherever it stands.
      variables: { type: 'string', default: path.join(ROOT, '.env.e2e') },
      file: { type: 'string', default: LIVE_RUNS },
    },
    allowPositionals: true,
  });
  if (positionals.length === 0) {
    list(values.file);
    return;
  }
  const file = path.resolve(values.variables);
  if (fs.existsSync(file)) process.loadEnvFile(file);
  const routes = [];
  for (const name of positionals) {
    const named = ROUTES.filter((route) => route.id === name || route.subpath === name);
    if (named.length === 0) throw new Error(`No route is ${name}: pnpm test:live lists them.`);
    routes.push(...named);
  }
  // A person is asked for everything first, and may leave the rest to run.
  for (const route of routes) await completeVariables(route, file);
  for (const route of routes) {
    console.log(`${route.name} (${route.id})`);
    const session = await route.session?.();
    Object.assign(process.env, session?.variables);
    let tally;
    try {
      tally = await runRoute(route);
    } finally {
      await session?.close();
    }
    record(values.file, route, tally);
    console.log(`${tally.passed} passed, ${tally.failed} failed, ${tally.skipped} skipped`);
    if (tally.failed > 0 || tally.passed === 0) process.exitCode = 1;
  }
};

if (require.main === module) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = { envLineOf, onceOf, redact, withVariable };
