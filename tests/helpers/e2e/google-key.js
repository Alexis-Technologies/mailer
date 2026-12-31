// Not ported: the key of a service account of Google that a person makes in a
// console for a live run, of ./fcm or ./google-chat: the browser downloads it,
// and the run takes it from there.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { waitFor } = require('./capture.js');

const DOWNLOAD_MILLISECONDS = 1_800_000;

// Waits for a new key whose name matches. One that was there before is left
// alone: it may be of a project that is not for tests.
const waitForKey = async (pattern, say) => {
  const folder = path.join(os.homedir(), 'Downloads');
  const keysOf = () => fs.readdirSync(folder).filter((name) => pattern.test(name));
  const before = new Set(keysOf());
  say(`Waiting for a new key in ${folder}…`);
  const look = async () => {
    const name = keysOf().find((found) => !before.has(found));
    if (name === undefined) return undefined;
    try {
      return { name, account: JSON.parse(fs.readFileSync(path.join(folder, name), 'utf8')) };
    } catch {
      // Not written whole yet.
      return undefined;
    }
  };
  const { name, account } = await waitFor(look, 'No key came.', DOWNLOAD_MILLISECONDS);
  say(`The key of the project ${account.project_id}, kept in .env.e2e: ${name} may be deleted.`);
  return JSON.stringify(account);
};

module.exports = { waitForKey };
