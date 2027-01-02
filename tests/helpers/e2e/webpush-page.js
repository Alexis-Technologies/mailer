// Not ported: the page a browser subscribes to pushes on, and the server of it
// on this machine, where a page needs no certificate. Its service worker shows
// each push and gives back what the browser decrypted of it, so a run tells
// what arrived, not what a push service took.
const { createServer } = require('node:http');
const { waitFor } = require('./capture.js');

// One port for every run: a service worker belongs to its origin, and reports
// to the run of the day.
const PORT = 4517;
const ORIGIN = `http://localhost:${PORT}`;
const MAX_BODY_BYTES = 65_536;
const ARRIVE_MILLISECONDS = 30_000;
// Google answers one new subscription in five as gone, in its first seconds.
const SETTLE_MILLISECONDS = 15_000;

const page = (publicKey) => `<!doctype html>
<html lang="en">
  <meta charset="utf-8" />
  <title>mailer e2e: Web Push</title>
  <style>
    body { font: 18px/1.5 system-ui; max-width: 34rem; margin: 15vh auto; padding: 0 1rem }
    button { font: inherit; padding: 0.6rem 1.2rem }
  </style>
  <h1>Web Push of @alexify/mailer</h1>
  <p>The live run pushes some twenty notifications to this browser, one in place of another.</p>
  <p><button>Allow notifications</button></p>
  <p role="status"></p>
  <script>
    const status = document.querySelector('[role=status]');
    const say = (text) => (status.textContent = text);
    const subscribe = async (scope) => {
      const registration = await navigator.serviceWorker.register('/worker.js', { scope });
      const worker = registration.installing ?? registration.waiting ?? registration.active;
      if (worker.state !== 'activated') {
        await new Promise((resolve) => {
          worker.addEventListener('statechange', () => worker.state === 'activated' && resolve());
        });
      }
      const old = await registration.pushManager.getSubscription();
      if (old) await old.unsubscribe();
      return registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: ${JSON.stringify(publicKey)},
      });
    };
    // Gives what it says at the end, for the run that starts the browser itself.
    const press = async () => {
      try {
        if (!('PushManager' in window)) return say('This browser takes no pushes.');
        if ((await Notification.requestPermission()) !== 'granted') {
          return say('Notifications are blocked: allow them for this site, then press again.');
        }
        say('Subscribing…');
        const subscription = await subscribe('/');
        const gone = await subscribe('/gone/');
        const dropped = JSON.stringify(gone);
        await gone.unsubscribe();
        const body = '{"subscription":' + JSON.stringify(subscription) + ',"gone":' + dropped + '}';
        const response = await fetch('/subscription', { method: 'POST', body });
        return say(response.ok ? 'Done. The run goes on by itself: this page may be closed, the browser not.' : await response.text());
      } catch (error) {
        return say(error.name + ': ' + error.message);
      }
    };
    document.querySelector('button').addEventListener('click', press);
  </script>
</html>
`;

const WORKER = `
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('push', (event) => {
  const text = event.data.text();
  // What FCM pushes holds the notification in a field, and none for data alone.
  const push = JSON.parse(text);
  const { title = 'mailer e2e', ...options } = push.notification ?? push;
  const report = fetch('/received', { method: 'POST', body: text }).catch(() => {});
  const show = self.registration.showNotification(title, { ...options, tag: 'mailer-e2e' });
  event.waitUntil(Promise.all([report, show]));
});
`;

const bodyOf = async (request) => {
  let body = '';
  for await (const chunk of request.setEncoding('utf8')) {
    body += chunk;
    if (body.length > MAX_BODY_BYTES) throw new Error('The body is too long.');
  }
  return body;
};

// Serves the page while `run` goes on: `onSubscription` hears what a browser
// subscribed with, `onPush` the text of a push it decrypted.
const withPage = async ({ publicKey = '', onSubscription, onPush }, run) => {
  const handle = async (request, response) => {
    const send = (status, type, body) => {
      response.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      response.end(body);
    };
    if (request.method === 'GET' && request.url === '/') {
      return send(200, 'text/html; charset=utf-8', page(publicKey));
    }
    if (request.method === 'GET' && request.url === '/worker.js') {
      return send(200, 'text/javascript; charset=utf-8', WORKER);
    }
    const hear = { '/subscription': onSubscription, '/received': onPush }[request.url];
    // The page and its worker alone: another site may post here as well.
    if (request.method !== 'POST' || hear === undefined || request.headers.origin !== ORIGIN) {
      return send(404, 'text/plain', 'Not here.');
    }
    const complaint = hear(await bodyOf(request));
    return send(complaint === undefined ? 200 : 400, 'text/plain; charset=utf-8', complaint ?? '');
  };
  const server = createServer((request, response) => {
    handle(request, response).catch((error) => response.writeHead(400).end(error.message));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(PORT, 'localhost', resolve);
  });
  try {
    return await run();
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
};

// What the browser decrypted of the push `send` sends it, told by its mark.
const receivePush = async (mark, send, complaint) => {
  const arrived = [];
  const onPush = (text) => {
    arrived.push(text);
  };
  return withPage({ onPush }, async () => {
    await send();
    const look = async () => arrived.find((push) => push.includes(mark));
    return waitFor(look, complaint, ARRIVE_MILLISECONDS);
  });
};

const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MILLISECONDS));

module.exports = { ORIGIN, receivePush, settle, withPage };
