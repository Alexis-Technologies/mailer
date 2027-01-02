// Not ported: the app that receives the pushes of ./apns in a simulator of Xcode,
// which APNs gives a real token of its sandbox on a Mac with Apple silicon. An app
// of a simulator takes no certificate and no profile: its entitlements are a
// section of its binary.
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { promisify } = require('node:util');

const run = promisify(execFile);
const SOURCE = path.join(__dirname, '..', '..', 'fixtures', 'e2e', 'push-receiver.swift');
const NAME = 'MailerPush';
// The oldest iOS the app runs on.
const IOS = '17.0';
const START_MILLISECONDS = 40_000;

const simctl = async (...args) => (await run('xcrun', ['simctl', ...args])).stdout;

const writePlist = async (file, entries) => {
  fs.writeFileSync(file, JSON.stringify(entries));
  await run('plutil', ['-convert', 'xml1', file]);
};

// Builds the app of a topic, in a folder of its own.
const buildReceiver = async (folder, { teamId, topic }) => {
  const app = path.join(folder, `${NAME}.app`);
  const entitlements = path.join(folder, 'entitlements.plist');
  fs.mkdirSync(app);
  await writePlist(entitlements, {
    'application-identifier': `${teamId}.${topic}`,
    'aps-environment': 'development',
  });
  await writePlist(path.join(app, 'Info.plist'), {
    CFBundleIdentifier: topic,
    CFBundleExecutable: NAME,
    CFBundleName: NAME,
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: '1.0',
    CFBundleVersion: '1',
    CFBundleSupportedPlatforms: ['iPhoneSimulator'],
    MinimumOSVersion: IOS,
    UIDeviceFamily: [1],
    UILaunchScreen: {},
    UIApplicationSceneManifest: { UIApplicationSupportsMultipleScenes: false },
    UIBackgroundModes: ['remote-notification'],
  });
  const section = ['-sectcreate', '__TEXT', '__entitlements', entitlements];
  await run('xcrun', [
    ...['--sdk', 'iphonesimulator', 'swiftc', '-O', '-parse-as-library', SOURCE],
    ...['-target', `${os.arch()}-apple-ios${IOS}-simulator`],
    ...section.flatMap((argument) => ['-Xlinker', argument]),
    ...['-o', path.join(app, NAME)],
  ]);
  await run('codesign', ['--force', '--sign', '-', app]);
  return app;
};

// The simulator that runs, or an iPhone started for the run and stopped after it.
const openSimulator = async () => {
  const { devices } = JSON.parse(await simctl('list', 'devices', 'available', '--json'));
  const all = Object.entries(devices)
    .filter(([runtime]) => runtime.includes('iOS'))
    .flatMap(([, found]) => found);
  const booted = all.find(({ state }) => state === 'Booted');
  if (booted !== undefined) return { id: booted.udid, close: async () => {} };
  const phone = all.findLast(({ name }) => name.startsWith('iPhone'));
  if (phone === undefined) throw new Error('Xcode has no simulator of an iPhone.');
  await simctl('bootstatus', phone.udid, '-b');
  return { id: phone.udid, close: () => simctl('shutdown', phone.udid) };
};

// Opens the app, and gives its token and the file it writes the pushes to.
const openReceiver = async (identity) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'mailer-push-'));
  const inbox = path.join(folder, 'inbox.jsonl');
  fs.writeFileSync(inbox, '');
  const app = await buildReceiver(folder, identity);
  const simulator = await openSimulator();
  await simctl('install', simulator.id, app);
  const launch = ['simctl', 'launch', '--console', '--terminate-running-process'];
  const child = spawn('xcrun', [...launch, simulator.id, identity.topic]);
  const close = async () => {
    child.kill();
    await simctl('terminate', simulator.id, identity.topic).catch(() => {});
    await simulator.close();
    fs.rmSync(folder, { recursive: true, force: true });
  };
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
      // The console tells the app's process first.
      if (!line.startsWith('{')) return;
      const told = JSON.parse(line);
      if (told.push !== undefined) return void fs.appendFileSync(inbox, `${line}\n`);
      if (told.failure !== undefined) return void fail(told.failure);
      clearTimeout(timer);
      resolve(told.token);
    });
  }).catch(async (error) => {
    await close();
    throw error;
  });
  return { token, inbox, close, simulator: simulator.id };
};

// What the app was given so far.
const readInbox = (inbox) =>
  fs
    .readFileSync(inbox, 'utf8')
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line));

// What the system of a simulator said of the pushes of a topic since a time: it
// gives no app a push of data alone, which a device does, but tells that it came.
const readArrivals = async (simulator, topic, since) => {
  const start = `@${Math.floor(since / 1000)}`;
  const where = `category == "RemoteNotifications" AND eventMessage CONTAINS "${topic}"`;
  const show = ['log', 'show', '--start', start, '--style', 'compact', '--predicate', where];
  return (await simctl('spawn', simulator, ...show)).split('\n');
};

module.exports = { openReceiver, readArrivals, readInbox };
