// Not ported: process warnings held to a few of each code a minute, so that
// a listener, a mirror or a logger that fails for every message does not
// fill the output of the process.

// No more than BURST warnings of a code go out a minute, and the first after
// it says how many were left out.
const BURST = 10;
const WINDOW_MS = 60 * 1000;
const periods = new Map();

/**
 * Emits a process warning, at most `BURST` of a code a minute.
 *
 * @param code The code of the warning.
 * @param text What it says.
 * @internal
 */
const warnLimited = (code, text) => {
  const now = performance.now();
  let period = periods.get(code);
  let said = text;
  if (period === undefined || now - period.start >= WINDOW_MS) {
    if (period !== undefined && period.skipped > 0) {
      said += ` (${period.skipped} more warnings of ${code} were left out in the last minute)`;
    }
    period = { start: now, count: 0, skipped: 0 };
    periods.set(code, period);
  }
  if (period.count >= BURST) {
    period.skipped++;
    return;
  }
  period.count++;
  process.emitWarning(said, { code });
};

/**
 * Tells a warning: a `warn` record of the component's logger when it has
 * one, a process warning (at most `BURST` of a code a minute) when it has
 * none, and nothing with `logger: false`.
 *
 * @param log The log of the component (internal/log.js).
 * @param code The code of the warning.
 * @param text What it says.
 * @internal
 */
const warnProcess = (log, code, text) => {
  if (log.hasLogger) return void log.write('warn', { code }, text);
  if (log.quiet) return;
  warnLimited(code, text);
};

module.exports = { warnLimited, warnProcess };
