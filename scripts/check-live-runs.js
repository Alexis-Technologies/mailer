/**
 * Checks that every channel of every provider the exports map ships has run
 * live, run by `pnpm run release` before `pnpm publish`: from 2.0 a provider is
 * released only after each of its routes (tests/helpers/e2e/routes.js: a
 * channel, and a way of signing in where there are two) passed on a real
 * account. The runs are in tests/e2e/live-runs.json, `{ "<route>": { result:
 * 'pass', date, version, commit, tests } }`, written by `pnpm test:live
 * <route>`; `node scripts/provider-places.js <subpath>` lists what to remove
 * of a provider that did not run. A route may be `exempt`, by a decision of the
 * maintainer whose reason it gives: it ships without a run, its docs page says
 * so, and this check names it.
 *
 * Usage: node scripts/check-live-runs.js [--file <live-runs.json>]
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const LIVE_RUNS = path.join(ROOT, 'tests', 'e2e', 'live-runs.json');
// The module every transport of a channel fails through.
const CHANNEL_FAILURE = "require('../internal/channel/failure.js')";
const ROOT_TYPES = /import type \{([^}]*)\} from '\.\.\/\.\.\/index\.js';/;
// The message of the root types a transport of each channel takes.
const CHANNEL_OF_MESSAGE = new Map([
  ['SmsMessage', 'sms'],
  ['RcsMessage', 'rcs'],
  ['WhatsAppMessage', 'whatsapp'],
  ['MessengerMessage', 'messenger'],
  ['InstagramMessage', 'instagram'],
  ['TelegramMessage', 'telegram'],
  ['ViberMessage', 'viber'],
  ['SlackMessage', 'slack'],
  ['DiscordMessage', 'discord'],
  ['TeamsMessage', 'teams'],
  ['GoogleChatMessage', 'google-chat'],
  ['PushMessage', 'push'],
]);

/**
 * The subpaths of the exports map that are providers of a channel.
 *
 * @param manifest The package.json.
 * @param root The root of the package.
 * @returns The subpaths, without `./`.
 */
const channelProvidersOf = (manifest, root) => {
  const providers = [];
  for (const key of Object.keys(manifest.exports)) {
    const subpath = key.slice(2);
    const directory = path.join(root, 'src', subpath);
    if (key === '.' || subpath.includes('/') || !fs.existsSync(directory)) continue;
    for (const file of fs.readdirSync(directory)) {
      if (!file.endsWith('.js')) continue;
      if (fs.readFileSync(path.join(directory, file), 'utf8').includes(CHANNEL_FAILURE)) {
        providers.push(subpath);
        break;
      }
    }
  }
  return providers;
};

/**
 * The channels a provider sends: those of the messages its d.ts takes.
 *
 * @param subpath The subpath, without `./`.
 * @param root The root of the package.
 * @returns The names of the channels.
 */
const channelsOf = (subpath, root) => {
  const types = fs.readFileSync(path.join(root, 'src', subpath, 'index.d.ts'), 'utf8');
  const channels = [];
  for (const name of (ROOT_TYPES.exec(types)?.[1] ?? '').split(',')) {
    const channel = CHANNEL_OF_MESSAGE.get(name.trim());
    if (channel !== undefined) channels.push(channel);
  }
  return channels;
};

/**
 * What did not run live: the routes without a run that passed, but those
 * exempt, and the channels no route runs.
 *
 * @param providers `{ subpath, channels }` of each provider.
 * @param routes `{ id, subpath, channel, exempt? }` of each route.
 * @param runs The runs, by the id of their route.
 * @returns `{ subpath, missing }` of each provider that is not ready, `missing`
 * the routes, or the channels without one.
 */
const missingRuns = (providers, routes, runs) => {
  const problems = [];
  for (const { subpath, channels } of providers) {
    const missing = [];
    const own = routes.filter((route) => route.subpath === subpath);
    for (const { id, exempt } of own) {
      if (runs[id]?.result !== 'pass' && exempt === undefined) missing.push(id);
    }
    for (const channel of channels) {
      if (!own.some((route) => route.channel === channel)) missing.push(`${channel} (no route)`);
    }
    // A provider whose channels cannot be read is not one that ran.
    if (own.length === 0 && channels.length === 0) missing.push('its channels are not known');
    if (missing.length > 0) problems.push({ subpath, missing });
  }
  return problems;
};

const readRuns = (file) => (fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});

const providersOf = (manifest, root) =>
  channelProvidersOf(manifest, root).map((subpath) => ({
    subpath,
    channels: channelsOf(subpath, root),
  }));

if (require.main === module) {
  const { ROUTES } = require('../tests/helpers/e2e/routes.js');
  const index = process.argv.indexOf('--file');
  const file = index === -1 ? LIVE_RUNS : path.resolve(process.argv[index + 1]);
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const runs = readRuns(file);
  const problems = missingRuns(providersOf(manifest, ROOT), ROUTES, runs);
  for (const { id, exempt } of ROUTES) {
    if (exempt !== undefined && runs[id]?.result !== 'pass') {
      console.log(`Released without a live run: ${id}, ${exempt}`);
    }
  }
  if (problems.length > 0) {
    const lines = problems.map(({ subpath, missing }) => `  ${subpath}: ${missing.join(', ')}`);
    console.error(
      `These routes have no live run that passed (${path.relative(ROOT, file)}):\n` +
        `${lines.join('\n')}\n` +
        'Run each on a real account, pnpm test:live <route>, or take its provider out of the ' +
        'release: node scripts/provider-places.js <subpath> lists where it is.',
    );
    process.exitCode = 1;
  } else {
    console.log('Every other channel of every provider has a live run that passed.');
  }
}

module.exports = { LIVE_RUNS, channelProvidersOf, channelsOf, missingRuns, providersOf, readRuns };
