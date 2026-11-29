// Not ported: a function the application passes to a decorator (a listener, a
// hook, a store) that throws: the send and its receipt go on, and the failure
// is told rather than vanishing: to the logger of the component when it has
// one, as a process warning when it has none, and not at all with
// `logger: false`.

const { redactRecipients } = require('./redact-addresses.js');
const { warnProcess } = require('./warn.js');

// A thrown value as text: one with no prototype, or whose toString throws,
// is said to be one.
const textOf = (value) => {
  try {
    return String(value);
  } catch {
    return 'a value that cannot be printed';
  }
};

// The text of what was thrown, with the addresses in it redacted: an SMTP
// rejection or a store's error names a recipient, which no warning should.
const describeThrown = (error) =>
  redactRecipients(error instanceof Error ? error.message : textOf(error));

// Tells, as warnProcess does, of a function of the application that
// threw.
const warnThrown = (log, what, error, code) =>
  warnProcess(log, code, `${what} threw: ${describeThrown(error)}`);

// Calls a listener of the application, which watches and decides nothing:
// what it throws, and the rejection of a promise it returns, are told, never
// the failure of what it watches.
const callListener = (log, what, code, call) => {
  try {
    const result = call();
    if (typeof result?.then === 'function') {
      result.then(undefined, (error) => warnThrown(log, what, error, code));
    }
  } catch (error) {
    warnThrown(log, what, error, code);
  }
};

module.exports = { warnProcess, describeThrown, warnThrown, callListener };
