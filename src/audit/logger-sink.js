// Not ported: an audit sink that writes each event as a record of the
// pino-like logger the application passes in, `message.<state>` with the
// channel of its message (`email` for an event of 1.x, which has none): a
// failure at `error`, an unknown delivery, a bounce, a complaint and an
// expiry at `warn`, the rendering and the submission at `debug`, the rest at
// `info`.

const { createLog } = require('../internal/log.js');
const { MailerTypeError } = require('../core/errors.js');

const DEFAULT_LEVELS = Object.freeze({
  queued: 'info',
  rendered: 'debug',
  submitted: 'debug',
  accepted: 'info',
  sent: 'info',
  delivered: 'info',
  read: 'info',
  bounced: 'warn',
  complained: 'warn',
  failed: 'error',
  expired: 'warn',
  delivery_unknown: 'warn',
});

const LEVELS = new Set(['trace', 'debug', 'info', 'warn', 'error', 'fatal']);

/**
 * Makes an audit sink of a logger.
 *
 * @param logger A pino-like logger.
 * @param options `levels`, the level of each state, over the defaults.
 * @returns The sink.
 * @throws {TypeError} If the logger is none or a level is unknown.
 */
const createLoggerAuditSink = (logger, options = {}) => {
  if (logger === null || typeof logger !== 'object') {
    throw new MailerTypeError('createLoggerAuditSink needs a logger, such as pino().', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  const levels = { ...DEFAULT_LEVELS, ...options.levels };
  for (const state of Object.keys(levels)) {
    if (!LEVELS.has(levels[state])) {
      throw new MailerTypeError(
        `The level of ${state} must be one of a logger's: ${levels[state]}`,
        { code: 'ALX_ERR_INVALID_CONFIG' },
      );
    }
  }
  const log = createLog(logger, { component: 'audit' });
  return {
    append(event) {
      log.write(
        levels[event.state] ?? 'info',
        () => ({ ...event, channel: event.channel ?? 'email' }),
        `message.${event.state}`,
      );
    },
  };
};

module.exports = { createLoggerAuditSink };
