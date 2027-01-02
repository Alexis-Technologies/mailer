// Not ported: a push as the body of messages:send of FCM HTTP v1
// (https://firebase.google.com/docs/reference/fcm/rest/v1/projects.messages):
// its token or topic, its title and text as the notification, its data, its
// picture, its priority and its expiry on each platform, and the payload as
// overrides over them; the reserved keys of its data refused before the
// request.

const { Buffer } = require('node:buffer');
const { InvalidMessageError } = require('../internal/channel/failure.js');
const { RefusalError } = require('../internal/refusal.js');

// The longest FCM keeps a message, four weeks.
const MAX_TTL_SECONDS = 28 * 24 * 60 * 60;
// The most a push of FCM carries, the keys and the values of its notification
// and its data (a browser takes less, which its token does not tell).
const MAX_PAYLOAD_BYTES = 4096;
// The keys of data FCM refuses: its own words, and its prefixes.
const RESERVED_KEYS = new Set(['from', 'message_type']);
const RESERVED_PREFIXES = ['google.', 'gcm.notification.'];
const TARGETS = new Set(['token', 'topic', 'condition']);

const invalid = (message) => new InvalidMessageError(`FCM: ${message}`);
const unsupported = (message) => new RefusalError(`FCM: ${message}`);

const isPlainObject = (value) =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// The payload over the message: its objects merged into ours, key by key,
// anything else in their place.
const merge = (base, over) => {
  const merged = { ...base };
  const keys = Object.keys(over);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const value = over[key];
    merged[key] =
      isPlainObject(value) && isPlainObject(base[key]) ? merge(base[key], value) : value;
  }
  return merged;
};

const checkData = (data) => {
  const keys = Object.keys(data);
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    if (RESERVED_KEYS.has(key)) throw invalid(`the key ${key} of data is FCM's own.`);
    for (const prefix of RESERVED_PREFIXES) {
      if (key.startsWith(prefix)) throw invalid(`a key of data starts with ${prefix}, FCM's own.`);
    }
  }
};

// The bytes of some fields as FCM counts them: a quote of a value is one, not
// the two of its JSON.
const bytesOf = (fields) => {
  let bytes = 0;
  if (!isPlainObject(fields)) return bytes;
  const keys = Object.keys(fields);
  for (let i = 0; i < keys.length; i++) {
    const value = fields[keys[i]];
    const text = typeof value === 'string' ? value : `${JSON.stringify(value)}`;
    bytes += Buffer.byteLength(keys[i]) + Buffer.byteLength(text);
  }
  return bytes;
};

// The priority and the expiry, as each platform takes them (V16: not on
// Android alone).
const platformsOf = (message, now, silent) => {
  const android = {};
  const apns = { headers: {} };
  const webpush = { headers: {} };
  if (message.priority === 'high') {
    android.priority = 'HIGH';
    // A push of data alone takes no priority 10 on iOS, FCM says: 5.
    apns.headers['apns-priority'] = silent ? '5' : '10';
    webpush.headers.Urgency = 'high';
  } else if (message.priority === 'low') {
    android.priority = 'NORMAL';
    apns.headers['apns-priority'] = '5';
    webpush.headers.Urgency = 'low';
  }
  if (message.expiresAt !== undefined) {
    const at = message.expiresAt.getTime();
    const seconds = Math.min(MAX_TTL_SECONDS, Math.max(0, Math.ceil((at - now()) / 1000)));
    android.ttl = `${seconds}s`;
    apns.headers['apns-expiration'] = `${Math.max(0, Math.floor(at / 1000))}`;
    webpush.headers.TTL = `${seconds}`;
  }
  const platforms = {};
  if (Object.keys(android).length > 0) platforms.android = android;
  if (Object.keys(apns.headers).length > 0) platforms.apns = apns;
  if (Object.keys(webpush.headers).length > 0) platforms.webpush = webpush;
  return platforms;
};

// The body of messages:send of a push.
const convertMessage = (message, config) => {
  if (message.channel !== 'push') {
    throw unsupported(`the transport sends pushes, not messages of ${message.channel ?? 'email'}.`);
  }
  const to = message.to ?? {};
  if (to.token === undefined && to.topic === undefined) {
    throw unsupported(
      'a push of FCM goes to a token or a topic, not to a subscription of Web Push.',
    );
  }
  if (message.buttons !== undefined) throw unsupported('a push carries no buttons.');
  const fcm = to.token === undefined ? { topic: to.topic } : { token: to.token };
  const notification = {};
  if (message.title !== undefined) notification.title = message.title;
  if (message.text !== undefined) notification.body = message.text;
  if (message.media !== undefined && message.media.length > 0) {
    const picture = message.media[0];
    if (message.media.length > 1 || picture.url === undefined) {
      throw unsupported('a push carries one picture, at its URL.');
    }
    notification.image = picture.url;
  }
  if (Object.keys(notification).length > 0) fcm.notification = notification;
  if (message.data !== undefined) {
    checkData(message.data);
    fcm.data = { ...message.data };
  }
  const platforms = platformsOf(message, config.now ?? Date.now, fcm.notification === undefined);
  Object.assign(fcm, platforms);
  let sent = fcm;
  if (message.payload !== undefined) {
    const keys = Object.keys(message.payload);
    for (let i = 0; i < keys.length; i++) {
      if (TARGETS.has(keys[i])) throw invalid(`the payload cannot set ${keys[i]}.`);
    }
    sent = merge(fcm, message.payload);
  }
  if (fcm.notification === undefined && fcm.data === undefined && message.payload === undefined) {
    throw invalid('a push needs a title, a text, data or a payload.');
  }
  const bytes = bytesOf(sent.notification) + bytesOf(sent.data);
  if (bytes > MAX_PAYLOAD_BYTES) {
    throw invalid(`the push carries ${bytes} bytes, more than the ${MAX_PAYLOAD_BYTES} of FCM.`);
  }
  return { message: sent };
};

module.exports = { convertMessage };
