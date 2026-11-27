// Not ported: the logging of what happens inside a transport, through
// the pino-like logger the application passes in.  Without one a transport
// writes nothing, except the warnings of warnDegradation and of
// internal/callback.js; with `logger: false`, not even those.

// What a logger's failure is, by its name and code alone: its text may name
// a recipient of the record it failed to write.
const failureOf = (error) => {
  const name = typeof error?.name === 'string' ? error.name : typeof error;
  return typeof error?.code === 'string' ? `${name} (${error.code})` : name;
};

// The logger bound to the component, or the logger itself when it has no
// `child()` or its `child()` throws: the records then carry the bindings.
const childOf = (logger, bindings, tell) => {
  if (typeof logger.child !== 'function') return logger;
  try {
    return logger.child(bindings) ?? logger;
  } catch (error) {
    tell(error);
    return logger;
  }
};

/**
 * Makes the log of a component: the logger bound to `bindings` through
 * `child()` when it has one, or with them merged into each record otherwise.
 * A record is built only for a level the logger would write, and a logger
 * that throws changes nothing of a send: its failure becomes a process
 * warning.
 *
 * @param logger The logger of the application, if any, or `false` for no
 * record and no warning.
 * @param bindings The properties of every record, such as `{ transport }`.
 * @returns The log of the component.
 * @internal
 */
const createLog = (logger, bindings) => {
  if (logger === false) return QUIET;
  if (logger === undefined || logger === null) return SILENT;
  // A logger that throws for every record would fill the output: its first
  // failure is told, the others not.
  let hasFailed = false;
  const tell = (error) => {
    if (hasFailed) return;
    hasFailed = true;
    process.emitWarning(
      `A logger passed to the mailer threw ${failureOf(error)}; its later failures are not told.`,
      { code: 'MAILER_LOGGER_FAILED' },
    );
  };
  const bound = childOf(logger, bindings, tell);
  const merge = bound === logger;
  const isEnabled = (level) => {
    if (typeof bound[level] !== 'function') return false;
    try {
      return bound.isLevelEnabled?.(level) ?? true;
    } catch (error) {
      tell(error);
      return false;
    }
  };
  return {
    hasLogger: true,
    quiet: false,
    isEnabled,
    /**
     * Writes a record, its properties given as an object or as a function
     * that builds them, called only when the level is written.
     */
    write(level, properties, message) {
      if (!isEnabled(level)) return;
      const built = typeof properties === 'function' ? properties() : properties;
      try {
        bound[level](merge ? { ...bindings, ...built } : built, message);
      } catch (error) {
        tell(error);
      }
    },
  };
};

const SILENT = Object.freeze({
  hasLogger: false,
  quiet: false,
  isEnabled: () => false,
  write: () => {},
});

// `logger: false`: no record, and none of the warnings a component prints
// without a logger.
const QUIET = Object.freeze({
  hasLogger: false,
  quiet: true,
  isEnabled: () => false,
  write: () => {},
});

/**
 * Warns that mail goes out with less protection than was asked for, such as
 * without TLS or without its DKIM signature: through the logger when there is
 * one, through `console.warn` otherwise, as the one thing a transport writes
 * without a logger, and not at all with `logger: false`.
 *
 * @param log The log of the component.
 * @param code The code of the warning, such as `MAILER_SMTP_PLAINTEXT`.
 * @param message What happened.
 * @param properties More properties of the record.
 * @internal
 */
const warnDegradation = (log, code, message, properties) => {
  if (log.hasLogger) return void log.write('warn', () => ({ code, ...properties }), message);
  if (log.quiet) return;
  // oxlint-disable-next-line no-console -- mail sent with less protection than asked, without a logger to tell
  console.warn(`${code}: ${message}`);
};

module.exports = { createLog, warnDegradation };
