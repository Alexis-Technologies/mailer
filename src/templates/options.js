// Not ported: the checks of the options of the engines of ./templates.  An
// option an engine keeps for itself, such as the file name its includes are
// read by, is refused rather than accepted and never read.

const { checkExtensions } = require('./environment.js');
const { MailerTypeError } = require('../core/errors.js');

// Checks the options passed on to an engine, and gives a copy of them.
const checkEngineOptions = (options, reserved, engine) => {
  if (options === undefined) return {};
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw new MailerTypeError(`The options of the ${engine} engine must be an object.`, {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  for (const name of Object.keys(options)) {
    if (reserved.has(name)) {
      throw new MailerTypeError(
        `${name} is set by the ${engine} engine of ./templates, which reads templates ` +
          'through its loader.',
        { code: 'ALX_ERR_INVALID_CONFIG' },
      );
    }
  }
  return { ...options };
};

// Refuses the options that turn off the escaping of an engine's output, or
// put an escaper of the application's in its place, unless the engine is
// given `allowUnescaped: true`: a template whose context a user wrote would
// otherwise put that user's HTML into the message.
const checkEscaping = (options, given, switches, engine) => {
  const allowed = options.allowUnescaped ?? false;
  if (typeof allowed !== 'boolean') {
    throw new MailerTypeError('allowUnescaped must be a boolean.', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  if (allowed) return;
  for (const name of Object.keys(given)) {
    const turnsOff = switches.get(name);
    if (turnsOff !== undefined && turnsOff(given[name])) {
      throw new MailerTypeError(
        `${name} turns off the escaping of the ${engine} engine: pass it allowUnescaped: true ` +
          'to allow that.',
        { code: 'ALX_ERR_INVALID_CONFIG' },
      );
    }
  }
};

// Checks the extensions of an engine.
const checkEngineExtensions = (extensions, defaults) => {
  if (extensions === undefined) return Object.freeze([...defaults]);
  const checked = checkExtensions(extensions, 'extensions');
  if (checked.length === 0) {
    throw new MailerTypeError('extensions must name one at least.', {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  return checked;
};

// Checks a record of functions, such as helpers or filters.
const checkFunctions = (record, what) => {
  if (record === undefined) return {};
  if (typeof record !== 'object' || record === null || Array.isArray(record)) {
    throw new MailerTypeError(`${what} must be an object of functions.`, {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  for (const name of Object.keys(record)) {
    if (typeof record[name] !== 'function') {
      throw new MailerTypeError(`${what}.${name} must be a function.`, {
        code: 'ALX_ERR_INVALID_CONFIG',
      });
    }
  }
  return record;
};

// Checks the module or class of an engine the application passes in.
const checkModule = (value, member, message) => {
  const ok =
    member === undefined ? typeof value === 'function' : typeof value?.[member] === 'function';
  if (!ok) throw new MailerTypeError(message, { code: 'ALX_ERR_INVALID_CONFIG' });
  return value;
};

module.exports = {
  checkEngineExtensions,
  checkEngineOptions,
  checkEscaping,
  checkFunctions,
  checkModule,
};
