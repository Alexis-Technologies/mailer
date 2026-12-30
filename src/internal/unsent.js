// Not ported: tells a request that never left from one that may
// have reached the server, for a request that must not be sent twice.

const diagnostics = require('node:diagnostics_channel');
const { isCertificateFailure } = require('../core/receipt.js');

// System error codes of a connection that was never made, so no request went
// out: a refused connection, an unknown or unreachable host.
const UNSENT_CODES = new Set([
  'ECONNREFUSED',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
]);

// The failures marked as of a request that never left, by what made them:
// the token a request waits for, which failed before it was sent.
const UNSENT = new WeakSet();

// Marks a failure as of a request that was never sent, such as the failure to
// get the token it was to carry.
const markUnsent = (error) => {
  if (error !== null && typeof error === 'object') UNSENT.add(error);
  return error;
};

// The code of a connection lost in its TLS handshake, an ECONNRESET, is that of
// one lost after the request. undici, the fetch of Node, tells the first by the
// error it then fails the requests with, which waited for that connection.
// Bun and Deno tell nothing, and there a reset stays ambiguous.
diagnostics.subscribe('undici:client:connectError', ({ error }) => {
  markUnsent(error);
});

// Whether a failed request certainly never reached the server: somewhere in
// its chain of causes is the code of a connection that was never made, as
// `fetch` reports it (`TypeError: fetch failed`, caused by the socket error),
// a failure marked by `markUnsent`, such as that of a connection which failed
// while it was made, or a certificate refused in the TLS
// handshake, which ends the connection before any request.
// Any other failure without a response, such as a timeout or a reset, may
// have come after the server received the request.
const isUnsentRequestError = (error) => {
  if (isCertificateFailure(error)) return true;
  let current = error;
  for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth++) {
    if (UNSENT_CODES.has(current.code) || UNSENT.has(current)) return true;
    current = current.cause;
  }
  return false;
};

module.exports = { markUnsent, isUnsentRequestError };
