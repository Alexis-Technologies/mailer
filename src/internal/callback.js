// Not ported: a function the application passes to a decorator (a listener, a
// hook, a store) that throws: the send and its receipt go on, and the failure
// is told rather than vanishing: to the logger of the component when it has
// one, as a process warning when it has none, and not at all with
// `logger: false`.

const { redactRecipients } = require('./redact-addresses.js');
const { warnProcess } = require('./warn.js');

/**
 * The text of what was thrown, with the addresses in it redacted: an SMTP
 * rejection or a store's error names a recipient, which no warning should.
 *
 * @internal
 */
const describeThrown = (error) =>
  redactRecipients(error instanceof Error ? error.message : String(error));

/**
 * Tells, as {@link warnProcess} does, of a function of the application that
 * threw.
 *
 * @param log The log of the component (internal/log.js).
 * @param what What threw, such as "The onStateChange of CircuitBreakerTransport".
 * @param error What it threw.
 * @param code The code of the warning.
 * @internal
 */
const warnThrown = (log, what, error, code) =>
  warnProcess(log, code, `${what} threw: ${describeThrown(error)}`);

module.exports = { describeThrown, warnProcess, warnThrown };
