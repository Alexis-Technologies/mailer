// Not ported: a file a person downloads from a console for a live run, which the
// run takes from the folder of the browser.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { waitFor } = require('./capture.js');

const DOWNLOAD_MILLISECONDS = 1_800_000;
const FOLDER = path.join(os.homedir(), 'Downloads');

// Waits for a new file whose name matches, read by `read`, which throws of one
// that is not written whole. One that was there before is left alone: it may be
// of a project that is not for tests.
const waitForDownload = async (pattern, read, complaint) => {
  const namesOf = () => fs.readdirSync(FOLDER).filter((name) => pattern.test(name));
  const before = new Set(namesOf());
  const look = async () => {
    const name = namesOf().find((found) => !before.has(found));
    if (name === undefined) return undefined;
    try {
      return { name, value: read(path.join(FOLDER, name)) };
    } catch {
      return undefined;
    }
  };
  return waitFor(look, complaint, DOWNLOAD_MILLISECONDS);
};

module.exports = { FOLDER, waitForDownload };
