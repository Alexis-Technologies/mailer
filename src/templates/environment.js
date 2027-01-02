// Not ported: what the engines of ./templates share: what an engine keeps for
// each renderer, the template it found missing by name, and the extensions
// templates are found by.

const { notFoundError } = require('./errors.js');
const { MailerTypeError } = require('../core/errors.js');

// What an engine keeps for each renderer, such as its environment: made by
// `make` for the first template of a renderer's includes, and kept by them in
// a WeakMap, so that it goes after `clear()`, which makes them anew, and with
// each render without a cache.
const perIncludes = (make, sizeOf) => {
  const instances = new WeakMap();
  return (includes) => {
    let instance = instances.get(includes);
    if (
      instance === undefined ||
      (sizeOf !== undefined && sizeOf(instance) >= includes.maxEntries)
    ) {
      instance = make(includes);
      instances.set(includes, instance);
    }
    return instance;
  };
};

// A cache of an engine, an object it reads and writes by key, bounded by the
// cache of the renderer: Nunjucks's `loader.cache`.
const boundedRecord = (cache) =>
  new Proxy(Object.create(null), {
    get: (target, key) => cache.get(key),
    set: (target, key, value) => {
      cache.set(key, value);
      return true;
    },
  });

// A template an engine read by its name, which is not there.
const missingTemplate = (name, from) =>
  notFoundError(name, [name], from === undefined ? undefined : { from });

// Whether a name ends with one of the extensions, the empty one aside.
const hasExtension = (name, extensions) => {
  for (const extension of extensions) {
    if (extension !== '' && name.endsWith(extension)) return true;
  }
  return false;
};

// Checks a list of extensions, each with its dot.
const checkExtensions = (extensions, what) => {
  if (!Array.isArray(extensions)) {
    throw new MailerTypeError(`${what} must be an array of extensions, such as [".hbs"].`, {
      code: 'ALX_ERR_INVALID_CONFIG',
    });
  }
  for (const extension of extensions) {
    if (typeof extension !== 'string' || extension.length < 2 || extension[0] !== '.') {
      throw new MailerTypeError(
        `An extension starts with its dot, such as ".hbs": ${String(extension)}`,
        { code: 'ALX_ERR_INVALID_CONFIG' },
      );
    }
  }
  return Object.freeze([...extensions]);
};

module.exports = { perIncludes, boundedRecord, missingTemplate, hasExtension, checkExtensions };
