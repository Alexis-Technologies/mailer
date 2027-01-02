// Not ported: the key of a service account of Google that a person makes in a
// console for a live run, of ./fcm or ./google-chat: the browser downloads it,
// and the run takes it from there.
const fs = require('node:fs');
const { FOLDER, waitForDownload } = require('./downloads.js');

const readKey = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

// Waits for a new key whose name matches.
const waitForKey = async (pattern, say) => {
  say(`Waiting for a new key in ${FOLDER}…`);
  const { name, value: account } = await waitForDownload(pattern, readKey, 'No key came.');
  say(`The key of the project ${account.project_id}, kept in .env.e2e: ${name} may be deleted.`);
  return JSON.stringify(account);
};

module.exports = { waitForKey };
