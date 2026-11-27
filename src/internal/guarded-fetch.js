// Not ported: the fetch of a URL a user gave (an attachment, the endpoint of a
// subscription of Web Push) when the application passes none: a request over
// node:http and node:https whose socket connects only to an address the check
// of public-url.js allows, checked in the lookup of that socket, so that a
// name answering the check otherwise than the connection (DNS rebinding) is
// refused; and on an agent of its own, never the pool of the global fetch.

const http = require('node:http');
const https = require('node:https');
const { Readable } = require('node:stream');
const { callbackify } = require('node:util');
const { isPrivateAddress } = require('./public-url.js');

// The statuses whose response has no body.
const NO_BODY = new Set([204, 205, 304]);

// The answer of a lookup to what the socket asked: every address with
// `all`, the first one otherwise.
const answer = (addresses, options, callback) => {
  if (options?.all === true) return void callback(null, addresses);
  const first = addresses[0];
  callback(null, first.address, first.family);
};

// The addresses of a name, every one of them allowed, or the refusal; a name
// of no address is refused, as the check before a request refuses it.
const allowedAddresses = async (lookup, isAllowed, refusal, hostname) => {
  const addresses = await lookup(hostname, { all: true, verbatim: true });
  if (!Array.isArray(addresses) || addresses.length === 0) throw refusal();
  for (const entry of addresses) {
    if (!isAllowed(entry.address, entry.family)) throw refusal();
  }
  return addresses;
};
const lookupAllowed = callbackify(allowedAddresses);

// A lookup in the callback form a socket calls, over the promise form the
// application may pass.
const guardedLookup = (lookup, isAllowed, refusal) => (hostname, options, callback) =>
  lookupAllowed(lookup, isAllowed, refusal, hostname, (error, addresses) => {
    if (error !== null) return void callback(error);
    answer(addresses, options, callback);
  });

const headersOf = (init) => {
  const headers = Object.create(null);
  if (init === undefined || init === null) return headers;
  for (const entry of new Headers(init)) headers[entry[0]] = entry[1];
  return headers;
};

const responseOf = (message, method) => {
  const headers = new Headers();
  const raw = message.rawHeaders;
  for (let i = 0; i + 1 < raw.length; i += 2) headers.append(raw[i], raw[i + 1]);
  const isEmpty = method === 'HEAD' || NO_BODY.has(message.statusCode);
  if (isEmpty) message.resume();
  const body = isEmpty ? null : Readable.toWeb(message);
  return new Response(body, {
    status: message.statusCode,
    statusText: message.statusMessage,
    headers,
  });
};

/**
 * Makes a fetch whose connections reach only public addresses.
 *
 * @param options `lookup`, `dns.promises.lookup` or one of the
 * application's; `refusal()`, the error of an address refused; and
 * `isAllowed(address, family)`, for the tests (`!isPrivateAddress` by
 * default).
 * @returns A function of `fetch`'s shape for one request: `method`,
 * `headers`, `body` and `signal` of its init, no redirect followed.
 * @internal
 */
const createGuardedFetch = (options) => {
  const isAllowed = options.isAllowed ?? ((address, family) => !isPrivateAddress(address, family));
  const lookup = guardedLookup(options.lookup, isAllowed, options.refusal);
  return (input, init = {}) =>
    new Promise((resolve, reject) => {
      const url = input instanceof URL ? input : new URL(input);
      const client = url.protocol === 'https:' ? https : http;
      const method = init.method ?? 'GET';
      const signal = init.signal ?? undefined;
      const request = client.request(url, {
        method,
        headers: headersOf(init.headers),
        lookup,
        // A socket of its own: no keep-alive shared with code that does not
        // check where it connects.
        agent: false,
        signal,
      });
      request.once('response', (message) => {
        // A status that is none of HTTP (a 1xx left, a 600) is no Response.
        try {
          resolve(responseOf(message, method));
        } catch (error) {
          message.resume();
          reject(error);
        }
      });
      request.once('error', (error) => reject(signal?.aborted ? signal.reason : error));
      if (init.body === undefined || init.body === null) request.end();
      else request.end(init.body);
    });
};

module.exports = { createGuardedFetch };
