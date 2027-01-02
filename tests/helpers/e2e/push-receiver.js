// Not ported: the app that receives the pushes of ./apns on this Mac, built and
// signed with no Xcode: a certificate of development and a profile of the team,
// which Apple gives for the request made here, and a keychain of the app's own,
// so that the one of the person is not touched. All of it stays in a folder git
// ignores.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const ROOT = path.resolve(__dirname, '..', '..', '..');
const HOME = path.join(ROOT, '.env.e2e-apns');
const SOURCE = path.join(ROOT, 'tests', 'fixtures', 'e2e', 'push-receiver.swift');
const at = (name) => path.join(HOME, name);
const APP = at('MailerPush.app');
const BINARY = path.join(APP, 'Contents', 'MacOS', 'MailerPush');
// Of a keychain that is made, used and removed by one signing.
const PASSWORD = 'mailer-e2e';
// The authority between Apple's root and a certificate of development.
const AUTHORITY = 'https://www.apple.com/certificateauthority/AppleWWDRCAG3.cer';
const START_MILLISECONDS = 30_000;

// LibreSSL of the system: its PKCS #12 is the one the keychain reads.
const openssl = (...args) => execFileSync('/usr/bin/openssl', args, { stdio: 'pipe' });
const security = (...args) => execFileSync('security', args, { stdio: 'pipe' });

// The request of a certificate, its key kept beside it.
const requestCertificate = () => {
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  const files = ['-keyout', at('signing.key'), '-out', at('signing.csr')];
  if (!fs.existsSync(at('signing.csr'))) {
    openssl('req', '-new', '-newkey', 'rsa:2048', '-nodes', ...files, '-subj', '/CN=mailer e2e');
    fs.chmodSync(at('signing.key'), 0o600);
  }
  return at('signing.csr');
};

// The id Apple registers this Mac by.
const deviceId = () => {
  const told = execFileSync('system_profiler', ['SPHardwareDataType'], { encoding: 'utf8' });
  return /Provisioning UDID: (\S+)/.exec(told)[1];
};

// The team and the bundle id of a profile.
const readProfile = (file) => {
  const plist = at('profile.plist');
  fs.mkdirSync(HOME, { recursive: true, mode: 0o700 });
  fs.writeFileSync(plist, security('cms', '-D', '-i', file));
  const json = execFileSync('plutil', ['-extract', 'Entitlements', 'json', '-o', '-', plist]);
  const entitlements = JSON.parse(json);
  const id = entitlements['com.apple.application-identifier'];
  const environment = entitlements['com.apple.developer.aps-environment'];
  assert.ok(id, 'The profile is not of a Mac app.');
  assert.ok(environment, 'The profile has no push notifications: turn them on for the App ID.');
  return { teamId: id.slice(0, 10), topic: id.slice(11), environment };
};

const plistOf = (entries) => {
  const lines = Object.entries(entries).map(([key, value]) => {
    const told = value === true ? '<true/>' : `<string>${value}</string>`;
    return `<key>${key}</key>${told}`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>${lines.join('')}</dict></plist>\n`;
};

const sign = async () => {
  const keychain = at('signing.keychain-db');
  fs.rmSync(keychain, { force: true });
  const response = await fetch(AUTHORITY);
  fs.writeFileSync(at('authority.cer'), Buffer.from(await response.arrayBuffer()));
  openssl('x509', '-inform', 'DER', '-in', at('signing.cer'), '-out', at('signing.pem'));
  const pair = ['-inkey', at('signing.key'), '-in', at('signing.pem')];
  openssl('pkcs12', '-export', ...pair, '-out', at('signing.p12'), '-passout', `pass:${PASSWORD}`);
  const told = openssl('x509', '-in', at('signing.pem'), '-noout', '-fingerprint', '-sha1');
  const identity = `${told}`.trim().replace(/^.*=/, '').replaceAll(':', '');
  security('create-keychain', '-p', PASSWORD, keychain);
  try {
    security('unlock-keychain', '-p', PASSWORD, keychain);
    security('import', at('authority.cer'), '-k', keychain);
    const tool = ['-T', '/usr/bin/codesign'];
    security('import', at('signing.p12'), '-k', keychain, '-P', PASSWORD, ...tool);
    const list = ['-S', 'apple-tool:,apple:', '-s', '-k', PASSWORD];
    security('set-key-partition-list', ...list, keychain);
    const by = ['--keychain', keychain, '--entitlements', at('entitlements.plist')];
    execFileSync('codesign', ['--force', ...by, '--sign', identity, APP], { stdio: 'pipe' });
  } finally {
    security('delete-keychain', keychain);
    fs.rmSync(at('signing.p12'), { force: true });
  }
};

// Builds the app of a certificate and a profile Apple gave.
const buildReceiver = async (certificate, profile) => {
  const { teamId, topic, environment } = readProfile(profile);
  fs.copyFileSync(certificate, at('signing.cer'));
  fs.rmSync(APP, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(BINARY), { recursive: true });
  fs.copyFileSync(profile, path.join(APP, 'Contents', 'embedded.provisionprofile'));
  const info = {
    CFBundleIdentifier: topic,
    CFBundleExecutable: 'MailerPush',
    CFBundleName: 'MailerPush',
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: '1.0',
    CFBundleVersion: '1',
    LSUIElement: true,
  };
  fs.writeFileSync(path.join(APP, 'Contents', 'Info.plist'), plistOf(info));
  const entitlements = {
    'com.apple.application-identifier': `${teamId}.${topic}`,
    'com.apple.developer.team-identifier': teamId,
    'com.apple.developer.aps-environment': environment,
  };
  fs.writeFileSync(at('entitlements.plist'), plistOf(entitlements));
  execFileSync('swiftc', ['-O', SOURCE, '-o', BINARY], { stdio: 'pipe' });
  await sign();
  return { teamId, topic };
};

// Opens the app, and gives its token and the file it writes the pushes to.
const openReceiver = async () => {
  const inbox = at('inbox.jsonl');
  fs.writeFileSync(inbox, '');
  const child = spawn(BINARY, [], { stdio: ['ignore', 'pipe', 'pipe'] });
  const close = () => child.kill();
  let errors = '';
  child.stderr.on('data', (chunk) => (errors += chunk));
  const token = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The app got no token.')), START_MILLISECONDS);
    const fail = (reason) => {
      clearTimeout(timer);
      reject(new Error(`The app of the pushes: ${reason}`));
    };
    child.on('error', (error) => fail(error.message));
    child.on('exit', (code, signal) => fail(`it ended, ${code ?? signal}. ${errors}`));
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      const told = JSON.parse(line);
      if (told.push !== undefined) return void fs.appendFileSync(inbox, `${line}\n`);
      if (told.failure !== undefined) return void fail(told.failure);
      if (told.token === undefined) return;
      clearTimeout(timer);
      resolve(told.token);
    });
  }).catch((error) => {
    close();
    throw error;
  });
  return { token, inbox, close };
};

// What the app was given so far.
const readInbox = (inbox) =>
  fs
    .readFileSync(inbox, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line));

module.exports = {
  buildReceiver,
  deviceId,
  openReceiver,
  readInbox,
  readProfile,
  requestCertificate,
};
