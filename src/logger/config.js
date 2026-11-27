// Ported from upyo v0.7.0 (packages/logtape/src/config.ts), adapted to a
// pino-like logger passed in: pino's level names, and no LogTape category.
// https://github.com/dahlia/upyo — MIT, Copyright 2025 Hong Minhee

const { MailerTypeError } = require('../core/errors.js');

/** The level names of pino (LogTape's `warning` is pino's `warn`). */
const LEVELS = ['trace', 'debug', 'info', 'warn', 'error', 'fatal'];
const LEVEL_NAMES = new Set(LEVELS);

/**
 * Resolves logger transport options with their defaults.
 *
 * @param options User-provided transport options.
 * @returns Fully resolved transport options.
 * @throws {MailerTypeError} `ALX_ERR_INVALID_CONFIG` if the logger is missing,
 *                     a level is not one of pino's, or the logger has no method for a configured level (that
 *                     of the retries only when a transport is wrapped).
 */
const resolveLoggerTransportOptions = (options) => {
  const { logger } = options;
  if (
    logger === undefined ||
    logger === null ||
    (typeof logger !== 'object' && typeof logger !== 'function')
  ) {
    throw new MailerTypeError(
      'Expected a logger: an object with a method per level, such as a pino logger.',
      { code: 'ALX_ERR_INVALID_CONFIG' },
    );
  }
  const levels = {
    sending: options.levels?.sending ?? 'debug',
    sent: options.levels?.sent ?? 'info',
    failed: options.levels?.failed ?? 'error',
    retrying: options.levels?.retrying ?? 'warn',
  };
  const wrapped = options.transport !== undefined && options.transport !== null;
  const events = Object.keys(levels);
  for (let i = 0; i < events.length; i++) {
    const event = events[i];
    const level = levels[event];
    // Only a wrapped transport retries, so a log-only transport needs no
    // method for the retries.
    if (event === 'retrying' && !wrapped) continue;
    if (!LEVEL_NAMES.has(level)) {
      throw new MailerTypeError(
        `Expected levels.${event} to be one of ${LEVELS.join(', ')}: ${JSON.stringify(level)}`,
        { code: 'ALX_ERR_INVALID_CONFIG' },
      );
    }
    if (typeof logger[level] !== 'function') {
      throw new MailerTypeError(
        `Expected the logger to have a ${level}() method for levels.${event}.`,
        { code: 'ALX_ERR_INVALID_CONFIG' },
      );
    }
  }
  return {
    transport: options.transport,
    logger,
    recordMessage: options.recordMessage ?? false,
    levels,
    generateId: options.generateId,
  };
};

module.exports = { resolveLoggerTransportOptions };
