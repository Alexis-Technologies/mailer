// Not ported: tells a bug in code, such as reading a property of undefined,
// from a failure of delivery, for the decorators that rethrow the one and
// report the other.

// The built-in errors of a bug in code, as opposed to a failure of delivery.
const PROGRAMMER_ERRORS = [TypeError, RangeError, ReferenceError, SyntaxError];

// A bug is told by its type and by what it carries, never by the words of its
// message: "connect" or "config" in the text of a TypeError are as likely in a
// bug as in a failure.  A failure of I/O carries a code (`ECONNRESET`, Bun's
// `ConnectionRefused`, mailer's `ALX_ERR_*` of refused input) or a cause
// (`fetch failed` keeps the socket error behind it); a bug carries neither.
const isProgrammerError = (error) => {
  for (const type of PROGRAMMER_ERRORS) {
    if (error instanceof type) return error.code === undefined && error.cause === undefined;
  }
  return false;
};

module.exports = { isProgrammerError };
