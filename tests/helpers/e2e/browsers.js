// Not ported: the Chrome and the Firefox of this machine for a live run of Web
// Push: windowless, each in a profile made for the run, with notifications
// allowed, driven over its own protocol (CDP, WebDriver BiDi) by the WebSocket
// of Node.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const START_ATTEMPTS = 60;
const START_MILLISECONDS = 400;

const FIREFOX_PREFS = {
  'permissions.default.desktop-notification': 1,
  'dom.webnotifications.requireuserinteraction': false,
  // Off under a driver unless it is set.
  'dom.push.connection.enabled': true,
  'browser.shell.checkDefaultBrowser': false,
  'datareporting.policy.dataSubmissionEnabled': false,
  'app.update.enabled': false,
};

const pathOf = (variable, places) => {
  const found = [process.env[variable], ...places].find((place) => place && fs.existsSync(place));
  if (found === undefined) throw new Error(`The browser is not found: set ${variable} to it.`);
  return found;
};

const connect = async (urlOf) => {
  for (let i = 0; i < START_ATTEMPTS; i++) {
    await new Promise((resolve) => setTimeout(resolve, START_MILLISECONDS));
    try {
      const socket = new WebSocket(await urlOf());
      await new Promise((resolve, reject) => {
        socket.onopen = resolve;
        socket.onerror = reject;
      });
      return socket;
    } catch {
      // Not started yet.
    }
  }
  throw new Error('The browser did not start.');
};

// Calls of a protocol of numbered messages, which both of them are.
const callerOf = (socket) => {
  const waiting = new Map();
  let id = 0;
  socket.onmessage = ({ data }) => {
    const answer = JSON.parse(data);
    waiting.get(answer.id)?.(answer);
    waiting.delete(answer.id);
  };
  return (method, params = {}, sessionId = undefined) =>
    new Promise((resolve, reject) => {
      id++;
      waiting.set(id, ({ result, error, message }) => {
        if (error === undefined) resolve(result);
        else reject(new Error(`${method}: ${message ?? error.message}`));
      });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
};

// Starts a browser on a port and a profile of its own, and gives its protocol
// and how to end it.
const start = async (command, argsOf, urlOf, prepare) => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mailer-e2e-'));
  prepare?.(profile);
  const child = spawn(command, argsOf(profile), { stdio: 'ignore' });
  const ended = new Promise((resolve) => {
    child.once('exit', resolve);
    child.once('error', resolve);
  });
  const close = async () => {
    child.kill();
    await ended;
    fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  };
  try {
    const socket = await connect(() => urlOf(profile));
    return { call: callerOf(socket), close };
  } catch (error) {
    await close();
    throw error;
  }
};

const openChrome = async (url) => {
  const command = pathOf('CHROME_PATH', [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
  ]);
  const argsOf = (profile) => [
    '--headless=new',
    `--user-data-dir=${profile}`,
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    'about:blank',
  ];
  // Chrome writes the port it took, and the path of its socket, in the profile.
  const urlOf = (profile) => {
    const text = fs.readFileSync(path.join(profile, 'DevToolsActivePort'), 'utf8');
    const [port, place] = text.split('\n');
    return `ws://127.0.0.1:${port}${place}`;
  };
  const { call, close } = await start(command, argsOf, urlOf);
  const { origin } = new URL(url);
  await call('Browser.grantPermissions', { origin, permissions: ['notifications'] });
  const { targetId } = await call('Target.createTarget', { url });
  const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
  const evaluate = async (expression) => {
    const options = { expression, awaitPromise: true, returnByValue: true, userGesture: true };
    const { result, exceptionDetails } = await call('Runtime.evaluate', options, sessionId);
    if (exceptionDetails !== undefined) throw new Error(`Chrome: ${result.description}`);
    return result.value;
  };
  // A target is there before its page is.
  const isLoaded = "location.href !== 'about:blank' && document.readyState === 'complete'";
  for (let i = 0; i < START_ATTEMPTS && !(await evaluate(isLoaded)); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { evaluate, close };
};

const openFirefox = async (url) => {
  const command = pathOf('FIREFOX_PATH', [
    '/Applications/Firefox.app/Contents/MacOS/firefox',
    '/usr/bin/firefox',
  ]);
  const argsOf = (profile) => [
    '--headless',
    '--no-remote',
    '--profile',
    profile,
    '--remote-debugging-port=0',
    'about:blank',
  ];
  const urlOf = (profile) => {
    const text = fs.readFileSync(path.join(profile, 'WebDriverBiDiServer.json'), 'utf8');
    const { ws_host: host, ws_port: port } = JSON.parse(text);
    return `ws://${host}:${port}/session`;
  };
  const prepare = (profile) => {
    const lines = Object.entries(FIREFOX_PREFS).map(
      ([name, value]) => `user_pref(${JSON.stringify(name)}, ${JSON.stringify(value)});\n`,
    );
    fs.writeFileSync(path.join(profile, 'user.js'), lines.join(''));
  };
  const { call, close } = await start(command, argsOf, urlOf, prepare);
  await call('session.new', { capabilities: {} });
  const { contexts } = await call('browsingContext.getTree');
  const [{ context }] = contexts;
  await call('browsingContext.navigate', { context, url, wait: 'complete' });
  const evaluate = async (expression) => {
    const options = { expression, target: { context }, awaitPromise: true, userActivation: true };
    const { result, exceptionDetails } = await call('script.evaluate', options);
    if (exceptionDetails !== undefined) throw new Error(`Firefox: ${exceptionDetails.text}`);
    return result.value;
  };
  return { evaluate, close };
};

module.exports = { openChrome, openFirefox };
