// Not ported: tests of the engines of ./templates on the real engines, which
// are devDependencies, with the cases where @nestjs-modules/mailer went wrong.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const ejs = require('ejs');
const handlebars = require('handlebars');
const pug = require('pug');
const mjml2html = require('mjml');
const { Liquid } = require('liquidjs');
const nunjucks = require('nunjucks');
const { Eta } = require('eta');
const mustache = require('mustache');
const juice = require('juice').default;
const { inline } = require('@css-inline/css-inline');
const React = require('react');
const { render } = require('@react-email/render');
const {
  createCssInliner,
  createEjsEngine,
  createEtaEngine,
  createHandlebarsEngine,
  createLiquidEngine,
  createMemoryLoader,
  createMjmlEngine,
  createMustacheEngine,
  createNunjucksEngine,
  createPugEngine,
  createReactEmailEngine,
  createTemplateRenderer,
  TemplateLoadError,
  TemplateNotFoundError,
  TemplateRenderError,
} = require('../../src/templates/index.js');
const { restoreMocksAfterEach } = require('../helpers/restore-mocks.js');

// A loader that counts its reads.
const countingLoader = (templates) => {
  const loader = createMemoryLoader(templates);
  const reads = [];
  return {
    reads,
    load: (name) => {
      reads.push(name);
      return loader.load(name);
    },
    loadSync: (name) => {
      reads.push(name);
      return loader.loadSync(name);
    },
  };
};

const renderWith = (engine, templates, input, options = {}) =>
  createTemplateRenderer({ engine, loader: createMemoryLoader(templates), ...options }).render(
    input,
  );

const failureOf = (promise) =>
  promise.then(
    () => assert.fail('expected a failure'),
    (error) => error,
  );

restoreMocksAfterEach();

describe('Templates', () => {
  it('should escape in EJS, include through the loader and keep raw output raw', async () => {
    const engine = createEjsEngine({ ejs });
    const templates = {
      'emails/welcome.ejs':
        '<p><%= name %></p><%- include("footer") %><%- include("./sign", { who: "me" }) %><%- raw %>',
      'partials/footer.ejs': '<footer><%= name %></footer>',
      'emails/sign.ejs': '<i><%= who %></i>',
    };
    const output = await renderWith(
      engine,
      templates,
      { template: 'emails/welcome', context: { name: '<Ada>', raw: '<b>bold</b>' } },
      { partials: ['partials'] },
    );
    assert.strictEqual(
      output.html,
      '<p>&lt;Ada&gt;</p><footer>&lt;Ada&gt;</footer><i>me</i><b>bold</b>',
    );
    const missing = await failureOf(
      renderWith(engine, { 'a.ejs': '<%- include("nope") %>' }, { template: 'a' }),
    );
    assert.ok(missing instanceof TemplateNotFoundError);
    assert.strictEqual(missing.from, 'a.ejs');
    const syntax = await failureOf(
      renderWith(engine, { 'a.ejs': '<% if ( %>' }, { template: 'a' }),
    );
    assert.ok(syntax instanceof TemplateRenderError);
    assert.strictEqual(syntax.phase, 'compile');
    assert.strictEqual(syntax.engine, 'ejs');
  });

  it('should read an EJS include against the template it is written in', async () => {
    // Before: against the template rendered, as EJS tells the includer no more
    // than the name written, so ./b of emails/parts/a read emails/b.
    const engine = createEjsEngine({ ejs });
    const templates = {
      'emails/welcome.ejs': '<%- include("./parts/a") %>',
      'emails/parts/a.ejs': 'a<%- include("./b") %><%- include("../c") %>',
      'emails/parts/b.ejs': 'b',
      'emails/b.ejs': 'wrong',
      'emails/c.ejs': 'c',
    };
    assert.strictEqual(
      (await renderWith(engine, templates, { template: 'emails/welcome' })).html,
      'abc',
    );
    const missing = await failureOf(
      renderWith(
        engine,
        { 'x/a.ejs': '<%- include("./y/b") %>', 'x/y/b.ejs': '<%- include("./nope") %>' },
        { template: 'x/a' },
      ),
    );
    assert.ok(missing instanceof TemplateNotFoundError);
    assert.deepStrictEqual(
      [missing.from, missing.tried],
      ['x/y/b.ejs', ['x/y/nope.ejs', 'x/y/nope']],
    );
  });

  it('should compile an EJS include once, in ejs.cache, for its renderer alone', async (t) => {
    // Before: \`cache: false\`, so EJS compiled every include of a template
    // on every render.
    const kept = new Map();
    const original = ejs.cache;
    ejs.cache = {
      get: (key) => kept.get(key),
      set: (key, value) => kept.set(key, value),
      remove: (key) => kept.delete(key),
      reset: () => kept.clear(),
    };
    t.after(() => {
      ejs.cache = original;
    });
    const compile = t.mock.method(ejs, 'compile');
    const engine = createEjsEngine({ ejs });
    const renderer = createTemplateRenderer({
      engine,
      loader: createMemoryLoader({
        'a.ejs': '<%- include("b") %><%- include("./c") %>',
        'b.ejs': 'b',
        'c.ejs': 'c<%= n %>',
      }),
    });
    for (let n = 0; n < 3; n++) {
      assert.strictEqual((await renderer.render({ template: 'a', context: { n } })).html, `bc${n}`);
    }
    assert.strictEqual(compile.mock.callCount(), 3, 'a, b and c, once each');
    assert.strictEqual(kept.size, 2);
    // Another renderer, its own templates of the same names, its own entries.
    const other = createTemplateRenderer({
      engine,
      loader: createMemoryLoader({ 'a.ejs': '<%- include("b") %>', 'b.ejs': 'other b' }),
    });
    assert.strictEqual((await other.render({ template: 'a' })).html, 'other b');
    assert.strictEqual(kept.size, 3);
    // clear() forgets what the renderer gave ejs.cache, and compiles anew.
    renderer.clear();
    assert.strictEqual(kept.size, 1);
    await renderer.render({ template: 'a', context: { n: 0 } });
    assert.strictEqual(
      compile.mock.callCount(),
      8,
      "the other renderer's two, and these three again",
    );
    // As many as the cache of the renderer keeps; an lru-cache deletes.
    const lru = new Map();
    ejs.cache = {
      get: (key) => lru.get(key),
      set: (key, value) => lru.set(key, value),
      delete: (key) => lru.delete(key),
    };
    const small = createTemplateRenderer({
      engine,
      loader: createMemoryLoader({
        'a.ejs': '<%- include("b") %><%- include("c") %>',
        'b.ejs': 'b',
        'c.ejs': 'c',
      }),
      cache: { maxEntries: 1 },
    });
    await small.render({ template: 'a' });
    assert.ok(lru.size <= 1);
    small.clear();
    assert.strictEqual(lru.size, 0);
    // Without a cache, EJS keeps nothing.
    const uncached = createTemplateRenderer({
      engine: createMjmlEngine({ mjml2html: (html) => ({ html, errors: [] }), engine }),
      loader: createMemoryLoader({ 'a.mjml.ejs': '<%- include("b") %>', 'b.ejs': 'b' }),
      cache: false,
    });
    assert.strictEqual((await uncached.render({ template: 'a' })).html, 'b');
    uncached.clear();
    assert.strictEqual(lru.size, 0);
    // MJML clears the engine inside it.
    const mjml = createTemplateRenderer({
      engine: createMjmlEngine({ mjml2html: (html) => ({ html, errors: [] }), engine }),
      loader: createMemoryLoader({ 'a.mjml.ejs': '<%- include("b") %>', 'b.ejs': 'b' }),
    });
    await mjml.render({ template: 'a' });
    assert.strictEqual(lru.size, 1);
    mjml.clear();
    assert.strictEqual(lru.size, 0);
  });

  it('should reject an async EJS template that throws, rather than hang the send', async () => {
    // Before, in @nestjs-modules/mailer: `rendered.then(render)` had no catch.
    const engine = createEjsEngine({ ejs, options: { async: true } });
    const output = await renderWith(
      engine,
      { 'a.ejs': '<p><%= await Promise.resolve(name) %></p>' },
      { template: 'a', context: { name: 'x' } },
    );
    assert.strictEqual(output.html, '<p>x</p>');
    const error = await failureOf(
      renderWith(
        engine,
        { 'a.ejs': '<% await fail() %>' },
        {
          template: 'a',
          context: {
            fail: async () => {
              throw new Error('async boom');
            },
          },
        },
      ),
    );
    assert.ok(error instanceof TemplateRenderError);
    assert.match(error.message, /async boom/);
    assert.strictEqual(error.phase, 'render');
  });

  it('should let no engine option turn off escaping unless allowUnescaped', async () => {
    // Before: noEscape, autoescape: false, an outputEscape of one's own and
    // autoEscape: false went through, and every value was written raw.
    const refused = [
      () => createHandlebarsEngine({ handlebars, options: { noEscape: true } }),
      () => createNunjucksEngine({ nunjucks, options: { autoescape: false } }),
      () => createLiquidEngine({ Liquid, options: { outputEscape: undefined } }),
      () => createLiquidEngine({ Liquid, options: { outputEscape: (value) => value } }),
      () => createEtaEngine({ Eta, options: { autoEscape: false } }),
      () => createEtaEngine({ Eta, options: { escapeFunction: String } }),
      () => createEjsEngine({ ejs, options: { escape: String } }),
    ];
    for (const make of refused) {
      assert.throws(make, /turns off the escaping .* allowUnescaped: true/);
    }
    assert.throws(() => createHandlebarsEngine({ handlebars, allowUnescaped: 'yes' }), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /allowUnescaped must be a boolean/,
    });
    // What keeps escaping on, or keeps the default, passes.
    createHandlebarsEngine({ handlebars, options: { noEscape: false } });
    createNunjucksEngine({ nunjucks, options: { autoescape: true } });
    createNunjucksEngine({ nunjucks, options: { autoescape: null } });
    createLiquidEngine({ Liquid, options: { outputEscape: 'escape' } });
    createEtaEngine({ Eta, options: { autoEscape: true } });
    const context = { name: '<b>' };
    const allowed = [
      [
        createHandlebarsEngine({ handlebars, options: { noEscape: true }, allowUnescaped: true }),
        'a.hbs',
        '{{name}}',
      ],
      [
        createNunjucksEngine({ nunjucks, options: { autoescape: false }, allowUnescaped: true }),
        'a.njk',
        '{{ name }}',
      ],
      [
        createLiquidEngine({ Liquid, options: { outputEscape: undefined }, allowUnescaped: true }),
        'a.liquid',
        '{{ name }}',
      ],
      [
        createEtaEngine({ Eta, options: { autoEscape: false }, allowUnescaped: true }),
        'a.eta',
        '<%= it.name %>',
      ],
      [
        createEjsEngine({ ejs, options: { escape: String }, allowUnescaped: true }),
        'a.ejs',
        '<%= name %>',
      ],
    ];
    for (const [engine, name, source] of allowed) {
      const output = await renderWith(engine, { [name]: source }, { template: 'a', context });
      assert.strictEqual(output.html, '<b>', engine.name);
    }
  });

  it('should read at most maxIncludes includes in a render, at most maxIncludeDepth deep', async () => {
    // Before: no bound, so a template that included in a loop, or a chain of
    // includes, read as many as it named.
    const items = [1, 2, 3, 4, 5];
    const looped = [
      [
        createMustacheEngine({ mustache }),
        { 'a.mustache': '{{#items}}{{> row}}{{/items}}', 'row.mustache': '.' },
      ],
      [
        createEjsEngine({ ejs }),
        { 'a.ejs': '<% for (const i of items) { %><%- include("row") %><% } %>', 'row.ejs': '.' },
      ],
      [
        createEtaEngine({ Eta }),
        {
          'a.eta': '<% for (const i of it.items) { %><%~ include("row") %><% } %>',
          'row.eta': '.',
        },
      ],
    ];
    for (const [engine, templates] of looped) {
      const options = { maxIncludes: 4 };
      const error = await failureOf(
        renderWith(engine, templates, { template: 'a', context: { items } }, options),
      );
      assert.ok(error instanceof TemplateRenderError, engine.name);
      assert.match(error.message, /more than 4 includes \(maxIncludes\)/, engine.name);
      const output = await renderWith(
        engine,
        templates,
        { template: 'a', context: { items } },
        { maxIncludes: 5 },
      );
      assert.strictEqual(output.html, '.....', engine.name);
    }
    const chain = {
      'a.hbs': 'a{{> b}}',
      'b.hbs': 'b{{> c}}',
      'c.hbs': 'c{{> d}}',
      'd.hbs': 'd',
    };
    const engine = createHandlebarsEngine({ handlebars });
    assert.strictEqual(
      (await renderWith(engine, chain, { template: 'a' }, { maxIncludeDepth: 3 })).html,
      'abcd',
    );
    const deep = await failureOf(
      renderWith(engine, chain, { template: 'a' }, { maxIncludeDepth: 2 }),
    );
    assert.ok(deep instanceof TemplateRenderError);
    assert.match(deep.message, /"d" of c.hbs is more than 2 includes deep/);
    assert.strictEqual(deep.cause.code, 'ALX_ERR_LIMIT_EXCEEDED');
    // A partial that names itself is no deeper for it.
    const tree = { 'a.hbs': '{{> node}}', 'node.hbs': '{{#if next}}{{> node next=false}}{{/if}}n' };
    const recursive = await renderWith(
      engine,
      tree,
      { template: 'a', context: { next: true } },
      { maxIncludeDepth: 2 },
    );
    assert.strictEqual(recursive.html, 'nn');
  });

  it('should refuse in the EJS engine what it sets itself', () => {
    assert.throws(() => createEjsEngine({}), /needs ejs/);
    for (const name of ['filename', 'root', 'views', 'includer', 'cache', 'client']) {
      assert.throws(() => createEjsEngine({ ejs, options: { [name]: 1 } }), new RegExp(name));
    }
    assert.throws(() => createEjsEngine({ ejs, options: 1 }), /must be an object/);
    assert.throws(() => createEjsEngine({ ejs, extensions: [] }), /name one at least/);
    assert.throws(() => createEjsEngine({ ejs, extensions: '.ejs' }), /must be an array/);
    assert.throws(() => createEjsEngine({ ejs, extensions: ['ejs'] }), /starts with its dot/);
    assert.deepStrictEqual(createEjsEngine({ ejs, extensions: ['.html'] }).extensions, ['.html']);
  });

  it('should keep the helpers and partials of Handlebars out of the global environment', async () => {
    // Before: helpers and partials were registered on the global handlebars,
    // so one application's leaked into another's.
    const loader = countingLoader({
      'welcome.hbs': '{{#> layouts/main}}{{upper name}}{{> footer}}{{/layouts/main}}',
      'layouts/main.hbs': '<html>{{> @partial-block}}</html>',
      'partials/footer.hbs': '<footer>{{> copyright}}</footer>',
      'partials/copyright.hbs': '©',
      'other.hbs': '{{#*inline "local"}}inline{{/inline}}{{> local}}{{> footer}}',
    });
    const configured = [];
    const engine = createHandlebarsEngine({
      handlebars,
      helpers: { upper: (value) => String(value).toUpperCase() },
      configure: (env) => configured.push(env),
    });
    const renderer = createTemplateRenderer({ engine, loader, partials: ['partials'] });
    assert.strictEqual(
      (await renderer.render({ template: 'welcome', context: { name: 'ada' } })).html,
      '<html>ADA<footer>©</footer></html>',
    );
    assert.strictEqual(handlebars.helpers.upper, undefined);
    assert.strictEqual(handlebars.partials.footer, undefined);
    assert.strictEqual(configured.length, 1);
    assert.notStrictEqual(configured[0], handlebars);
    // Partials are read once, not again on each send.
    const reads = loader.reads.length;
    await renderer.render({ template: 'welcome', context: { name: 'b' } });
    assert.strictEqual(loader.reads.length, reads);
    // An inline partial is not looked up in the loader.
    assert.strictEqual(
      (await renderer.render({ template: 'other' })).html,
      'inline<footer>©</footer>',
    );
    assert.ok(!loader.reads.includes('local.hbs'));
  });

  it('should fail in Handlebars on a missing or dynamic partial and on bad syntax', async () => {
    const engine = createHandlebarsEngine({ handlebars, options: { strict: true } });
    const missing = await failureOf(
      renderWith(engine, { 'a.hbs': '{{> nope}}' }, { template: 'a' }),
    );
    assert.ok(missing instanceof TemplateNotFoundError);
    assert.deepStrictEqual(missing.tried, ['nope.hbs', 'nope.handlebars', 'nope']);
    const dynamic = await failureOf(
      renderWith(engine, { 'a.hbs': '{{> (which)}}' }, { template: 'a', context: { which: 'x' } }),
    );
    assert.ok(dynamic instanceof TemplateRenderError);
    assert.strictEqual(dynamic.phase, 'render');
    const syntax = await failureOf(renderWith(engine, { 'a.hbs': '{{#if}}' }, { template: 'a' }));
    assert.strictEqual(syntax.phase, 'compile');
    // strict: true reaches compile.
    const strict = await failureOf(
      renderWith(engine, { 'a.hbs': '{{missing.key}}' }, { template: 'a' }),
    );
    assert.match(strict.message, /not defined/);
    // A string literal names a partial too.
    assert.strictEqual(
      (await renderWith(engine, { 'a.hbs': '{{> "b"}}', 'b.hbs': 'B' }, { template: 'a' })).html,
      'B',
    );
    assert.throws(() => createHandlebarsEngine({}), /needs handlebars/);
    assert.throws(() => createHandlebarsEngine({ handlebars, helpers: { x: 1 } }), /helpers.x/);
    assert.throws(() => createHandlebarsEngine({ handlebars, helpers: [] }), /object of functions/);
    assert.throws(() => createHandlebarsEngine({ handlebars, configure: 1 }), /configure/);
  });

  it(
    'should render a Handlebars partial that names itself, or one that names it back',
    { timeout: 10_000 },
    async () => {
      // Before: loading a partial waited for the partials it names, so one that
      // named itself waited for itself, and the render never settled.
      const engine = createHandlebarsEngine({ handlebars });
      const tree = {
        'tree.hbs': '<ul>{{#each items}}{{> node}}{{/each}}</ul>',
        'node.hbs':
          '<li>{{name}}{{#if children}}<ul>{{#each children}}{{> node}}{{/each}}</ul>{{/if}}</li>',
      };
      const items = [{ name: 'a', children: [{ name: 'b', children: [{ name: 'c' }] }] }];
      assert.strictEqual(
        (await renderWith(engine, tree, { template: 'tree', context: { items } })).html,
        '<ul><li>a<ul><li>b<ul><li>c</li></ul></li></ul></li></ul>',
      );
      const mutual = {
        'count.hbs': '{{> even n=3}}',
        'even.hbs': 'e{{n}}{{#if n}}{{> odd n=(dec n)}}{{/if}}',
        'odd.hbs': 'o{{n}}{{#if n}}{{> even n=(dec n)}}{{/if}}',
      };
      const counting = createHandlebarsEngine({ handlebars, helpers: { dec: (n) => n - 1 } });
      assert.strictEqual(
        (await renderWith(counting, mutual, { template: 'count' })).html,
        'e3o2e1o0',
      );
    },
  );

  it('should take a Handlebars partial for the template it resolves to, not the name written', async () => {
    // Before: partials were registered by the name written, so `./footer` of
    // b/y rendered the footer of a/x, whichever was compiled first.
    const engine = createHandlebarsEngine({ handlebars });
    const renderer = createTemplateRenderer({
      engine,
      loader: createMemoryLoader({
        'a/x.hbs': '{{> ./footer}}',
        'a/footer.hbs': 'A',
        'b/y.hbs': '{{> ./footer}}{{> "./footer"}}',
        'b/footer.hbs': 'B',
      }),
    });
    assert.strictEqual((await renderer.render({ template: 'a/x' })).html, 'A');
    assert.strictEqual((await renderer.render({ template: 'b/y' })).html, 'BB');
  });

  it('should read a partial that fails to load again on the next render', async () => {
    let fail = true;
    const loader = {
      load: (name) => {
        if (name === 'a.hbs') return { name, source: '{{> b}}' };
        if (name === 'b.hbs' && fail) throw new Error('flaky');
        return name === 'b.hbs' ? { name, source: 'B' } : undefined;
      },
    };
    const renderer = createTemplateRenderer({
      engine: createHandlebarsEngine({ handlebars }),
      loader,
    });
    await assert.rejects(renderer.render({ template: 'a' }), /flaky/);
    fail = false;
    renderer.clear();
    assert.strictEqual((await renderer.render({ template: 'a' })).html, 'B');
  });

  it('should fail in Mustache on a missing partial, where it rendered nothing', async () => {
    const engine = createMustacheEngine({ mustache });
    assert.strictEqual(
      (
        await renderWith(
          engine,
          { 'a.mustache': '{{name}}{{> b}}', 'b.mustache': '[{{name}}]' },
          { template: 'a', context: { name: '<x>' } },
        )
      ).html,
      '&lt;x&gt;[&lt;x&gt;]',
    );
    const missing = await failureOf(
      renderWith(engine, { 'a.mustache': '{{> nope}}' }, { template: 'a' }),
    );
    assert.ok(missing instanceof TemplateNotFoundError);
    const syntax = await failureOf(
      renderWith(engine, { 'a.mustache': '{{#open}}' }, { template: 'a' }),
    );
    assert.strictEqual(syntax.phase, 'compile');
    const tagged = createMustacheEngine({ mustache, tags: ['<%', '%>'] });
    assert.strictEqual(
      (
        await renderWith(
          tagged,
          { 'a.mustache': '<% name %>' },
          { template: 'a', context: { name: 'y' } },
        )
      ).html,
      'y',
    );
    // Its writer keeps what it parses, and clear() empties it.
    const renderer = createTemplateRenderer({
      engine,
      loader: createMemoryLoader({ 'a.mustache': 'a' }),
    });
    await renderer.render({ template: 'a' });
    await renderer.render({ template: 'a' });
    renderer.clear();
    assert.throws(() => createMustacheEngine({}), /needs mustache/);
    assert.throws(() => createMustacheEngine({ mustache, tags: ['<%'] }), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /two strings/,
    });
    // Without a cache, its writer keeps nothing.
    const uncached = createTemplateRenderer({
      engine,
      loader: createMemoryLoader({ 'a.mustache': 'a' }),
      cache: false,
    });
    assert.strictEqual((await uncached.render({ template: 'a' })).html, 'a');
  });

  it('should read a Mustache partial against the template it is written in', async () => {
    // Before: Mustache tells its partials nothing of the template they are
    // written in, so every name was read from the root.
    const engine = createMustacheEngine({ mustache });
    const templates = {
      'emails/a.mustache': '{{> ./parts/b}}',
      'emails/parts/b.mustache': 'b{{> ./c}}{{> ../d}}',
      'emails/parts/c.mustache': 'c',
      'emails/d.mustache': 'd',
      'emails/c.mustache': 'wrong',
    };
    assert.strictEqual((await renderWith(engine, templates, { template: 'emails/a' })).html, 'bcd');
    // A standalone partial is indented as Mustache indents it.
    const indented = { 'list.mustache': 'list:\n  {{> item}}\nend', 'item.mustache': 'one\ntwo\n' };
    assert.strictEqual(
      (await renderWith(engine, indented, { template: 'list' })).html,
      mustache.render(indented['list.mustache'], {}, { item: indented['item.mustache'] }),
    );
  });

  it('should read include and extends of Pug through the loader, its locals the context alone', async () => {
    const engine = createPugEngine({ pug, options: { doctype: 'html' } });
    const templates = {
      'emails/welcome.pug':
        'extends ../layouts/main\nblock content\n  p= name\n  p= filename\n  include ./footer\n  include /legal',
      'layouts/main.pug': 'html\n  body\n    block content',
      'emails/footer.pug': 'footer bye',
      'legal.pug': 'small legal',
    };
    // Before: options were merged over the context, so `filename` was Pug's.
    const output = await renderWith(engine, templates, {
      template: 'emails/welcome',
      context: { name: '<Ada>', filename: 'mine' },
    });
    assert.strictEqual(
      output.html,
      '<!DOCTYPE html><html><body><p>&lt;Ada&gt;</p><p>mine</p><footer>bye</footer><small>legal</small></body></html>',
    );
    const missing = await failureOf(
      renderWith(engine, { 'a.pug': 'include nope' }, { template: 'a' }),
    );
    assert.ok(missing instanceof TemplateNotFoundError);
    const out = await failureOf(
      renderWith(engine, { 'a.pug': 'include ../../etc/passwd' }, { template: 'a' }),
    );
    assert.ok(out instanceof TemplateNotFoundError);
    assert.throws(() => createPugEngine({}), /needs pug/);
    for (const name of ['filename', 'basedir', 'cache']) {
      assert.throws(() => createPugEngine({ pug, options: { [name]: '/' } }), new RegExp(name));
    }
    // A plugin of the application's runs beside the loader's.
    const seen = [];
    const preCodeGen = (ast) => {
      seen.push(ast.type);
      return ast;
    };
    const plugged = createPugEngine({ pug, options: { plugins: [{ preCodeGen }] } });
    await renderWith(plugged, { 'a.pug': 'p x' }, { template: 'a' });
    assert.deepStrictEqual(seen, ['Block']);
  });

  it('should look up a bare name in Pug as every engine does, with its extensions', async () => {
    // Before: a bare name was read against the file, and \`.pug\` was added
    // whatever the extensions of the engine.
    const templates = {
      'emails/welcome.pug': 'include footer\ninclude ./sign\ninclude legal.html',
      'emails/footer.pug': 'p wrong',
      'partials/footer.pug': 'footer bye',
      'emails/sign.pug': 'i sign',
      // Raw, as Pug includes a file of another extension.
      'legal.html': '<small>legal</small>',
    };
    const engine = createPugEngine({ pug });
    const output = await renderWith(
      engine,
      templates,
      { template: 'emails/welcome' },
      { partials: ['partials'] },
    );
    assert.strictEqual(output.html, '<footer>bye</footer><i>sign</i><small>legal</small>');
    const jade = createPugEngine({ pug, extensions: ['.jade'] });
    const own = await renderWith(
      jade,
      { 'a.jade': 'include b', 'b.jade': 'b jade', 'b.pug': 'b pug' },
      { template: 'a' },
    );
    assert.strictEqual(own.html, '<b>jade</b>');
    const missing = await failureOf(
      renderWith(jade, { 'a.jade': 'include nope' }, { template: 'a' }),
    );
    assert.ok(missing instanceof TemplateNotFoundError);
    assert.deepStrictEqual(
      [missing.template, missing.tried, missing.from],
      ['nope', ['nope.jade', 'nope'], 'a.jade'],
    );
  });

  it('should render MJML after the engine inside it, whose errors reach it', async () => {
    const inner = createHandlebarsEngine({ handlebars });
    const engine = createMjmlEngine({ mjml2html, engine: inner, onErrors: () => {} });
    assert.deepStrictEqual(engine.extensions, ['.mjml.hbs', '.mjml.handlebars']);
    const source =
      '---\nsubject: Hi {{name}}\n---\n<mjml><mj-body><mj-section><mj-column><mj-text>Hi {{name}}</mj-text></mj-column></mj-section></mj-body></mjml>';
    const output = await renderWith(
      engine,
      { 'a.mjml.hbs': source },
      { template: 'a', context: { name: 'Ada' } },
    );
    assert.match(output.html, /^<!doctype html>/i);
    assert.match(output.html, /Hi Ada/);
    assert.strictEqual(output.text, 'Hi Ada');
    assert.strictEqual(output.subject, 'Hi Ada');
    // Before: the error of the inner engine was dropped and MJML rendered
    // `undefined`.
    const broken = await failureOf(
      renderWith(engine, { 'a.mjml.hbs': '{{#if}}' }, { template: 'a' }),
    );
    assert.ok(broken instanceof TemplateRenderError);
    assert.strictEqual(broken.phase, 'compile');
  });

  it('should render a static MJML, which @nestjs-modules/mailer could not', async () => {
    const engine = createMjmlEngine({ mjml2html });
    const output = await renderWith(
      engine,
      {
        'a.mjml':
          '<mjml><mj-body><mj-section><mj-column><mj-text>Static</mj-text></mj-column></mj-section></mj-body></mjml>',
        'a.subject.mjml': 'Static subject',
      },
      { template: 'a' },
    );
    assert.match(output.html, /Static/);
    assert.strictEqual(output.subject, 'Static subject');
  });

  it('should tell the logger what MJML finds wrong, and nothing with logger: false', async (t) => {
    const bad =
      '<mjml><mj-body><mj-section><mj-column><mj-unknown/></mj-column></mj-section></mj-body></mjml>';
    const warned = [];
    t.mock.method(process, 'emitWarning', (_text, options) => warned.push(options?.code));
    t.mock.method(console, 'warn', (text) => warned.push(text));
    const records = [];
    const logger = { warn: (record, message) => records.push([record.code, message]) };
    for (const option of [false, logger]) {
      const engine = createMjmlEngine({ mjml2html, logger: option });
      // The template renders as it does without a logger.
      const output = await renderWith(engine, { 'a.mjml': bad }, { template: 'a' });
      assert.strictEqual(typeof output.html, 'string');
    }
    assert.deepStrictEqual(warned, []);
    assert.strictEqual(records.length, 1);
    assert.strictEqual(records[0][0], 'MAILER_TEMPLATE_MJML');
    assert.match(records[0][1], /^MJML found errors in a\.mjml: /);
  });

  it('should hear what MJML finds wrong, and fail the render when strict', async (t) => {
    const bad =
      '<mjml><mj-body><mj-section><mj-column><mj-unknown/></mj-column></mj-section></mj-body></mjml>';
    const heard = [];
    const soft = createMjmlEngine({
      mjml2html,
      onErrors: (errors, template) => heard.push([errors.length, template]),
    });
    await renderWith(soft, { 'a.mjml': bad }, { template: 'a' });
    assert.deepStrictEqual(heard, [[1, 'a.mjml']]);
    const warnings = [];
    const listener = (warning) => warnings.push(warning);
    process.on('warning', listener);
    t.after(() => process.off('warning', listener));
    await renderWith(createMjmlEngine({ mjml2html }), { 'b.mjml': bad }, { template: 'b' });
    await new Promise(setImmediate);
    assert.ok(warnings.some((warning) => warning.code === 'MAILER_TEMPLATE_MJML'));
    const strict = createMjmlEngine({ mjml2html, options: { validationLevel: 'strict' } });
    const error = await failureOf(renderWith(strict, { 'c.mjml': bad }, { template: 'c' }));
    assert.ok(error instanceof TemplateRenderError);
    const noHtml = createMjmlEngine({ mjml2html: () => ({}) });
    assert.match(
      (await failureOf(renderWith(noHtml, { 'd.mjml': bad }, { template: 'd' }))).message,
      /no html/,
    );
    assert.throws(() => createMjmlEngine({}), /needs mjml2html/);
    assert.throws(() => createMjmlEngine({ mjml2html, engine: {} }), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /must be a template engine/,
    });
    assert.throws(
      () => createMjmlEngine({ mjml2html, includes: 'yes' }),
      /includes must be a boolean/,
    );
    for (const name of [
      'filePath',
      'ignoreIncludes',
      'includePath',
      'mjmlConfigPath',
      'skeleton',
    ]) {
      assert.throws(
        () => createMjmlEngine({ mjml2html, options: { [name]: 1 } }),
        new RegExp(name),
      );
    }
  });

  it('should read mj-include of MJML only when let, and from the template on disk', async () => {
    const calls = [];
    const fake = (mjml, options) => {
      calls.push(options);
      return { html: `<html>${mjml}</html>`, errors: [] };
    };
    const loader = { load: (name) => ({ name, source: '<mjml/>', path: '/emails/a.mjml' }) };
    for (const includes of [false, true]) {
      const engine = createMjmlEngine({ mjml2html: fake, includes });
      await createTemplateRenderer({ engine, loader }).render({ template: 'a' });
    }
    assert.deepStrictEqual(calls[0], { validationLevel: 'soft', ignoreIncludes: true });
    assert.deepStrictEqual(calls[1], {
      validationLevel: 'soft',
      ignoreIncludes: false,
      filePath: '/emails/a.mjml',
    });
  });

  it('should escape in Liquid by default, its includes and layouts through the loader', async () => {
    const engine = createLiquidEngine({
      Liquid,
      filters: { shout: (value) => `${value}!` },
      configure: (liquid) => liquid.registerFilter('whisper', (value) => value.toLowerCase()),
    });
    const templates = {
      'emails/welcome.liquid':
        '{% layout "layouts/main" %}{% block content %}<p>{{ name | shout }}</p>{% render "footer" %}{% include "./sign" %}{{ raw | raw }}{% endblock %}',
      'layouts/main.liquid': '<html>{% block content %}{% endblock %}</html>',
      'partials/footer.liquid': '<footer>{{ "BYE" | whisper }}</footer>',
      'emails/sign.liquid': '<i>sign</i>',
    };
    // Before: liquidjs escapes nothing unless told.
    const output = await renderWith(
      engine,
      templates,
      { template: 'emails/welcome', context: { name: '<Ada>', raw: '<b>b</b>' } },
      { partials: ['partials'] },
    );
    assert.strictEqual(
      output.html,
      '<html><p>&lt;Ada&gt;!</p><footer>bye</footer><i>sign</i><b>b</b></html>',
    );
    const missing = await failureOf(
      renderWith(engine, { 'a.liquid': '{% render "nope" %}' }, { template: 'a' }),
    );
    // Before: liquidjs's own ENOENT, a TemplateRenderError.
    assert.ok(missing instanceof TemplateNotFoundError);
    assert.deepStrictEqual([missing.template, missing.tried], ['nope', ['nope.liquid']]);
    const out = await failureOf(
      renderWith(engine, { 'a.liquid': '{% include "../../x" %}' }, { template: 'a' }),
    );
    assert.ok(out instanceof TemplateNotFoundError);
    assert.deepStrictEqual(out.tried, []);
    // Own properties only: a prototype's are not read.
    const proto = Object.create({ secret: 's' });
    assert.strictEqual(
      (
        await renderWith(
          engine,
          { 'a.liquid': '[{{ o.secret }}]' },
          { template: 'a', context: { o: proto } },
        )
      ).html,
      '[]',
    );
    assert.throws(() => createLiquidEngine({}), /needs Liquid/);
    for (const name of ['root', 'fs', 'partials', 'cache']) {
      assert.throws(() => createLiquidEngine({ Liquid, options: { [name]: 1 } }), new RegExp(name));
    }
    // A template with an extension of its own.
    assert.strictEqual(
      (
        await renderWith(
          engine,
          { 'a.liquid': '{% render "b.html" %}', 'b.html': 'B' },
          { template: 'a' },
        )
      ).html,
      'B',
    );
  });

  it('should give Liquid limits by default, which its options override', async () => {
    // Before: liquidjs's own, none, so a template a tenant wrote could loop or
    // allocate until the process fell over.
    let liquid;
    const engine = createLiquidEngine({ Liquid, configure: (instance) => (liquid = instance) });
    await renderWith(engine, { 'a.liquid': 'x' }, { template: 'a' });
    assert.deepStrictEqual(
      [liquid.options.parseLimit, liquid.options.renderLimit, liquid.options.memoryLimit],
      [1024 * 1024, 1000, 1e8],
    );
    const huge = await failureOf(
      renderWith(
        engine,
        { 'a.liquid': '{% for i in (1..200000000) %}{% endfor %}' },
        { template: 'a' },
      ),
    );
    assert.ok(huge instanceof TemplateRenderError);
    assert.match(huge.message, /memory alloc limit exceeded/);
    const small = createLiquidEngine({ Liquid, options: { memoryLimit: 10 } });
    await assert.rejects(
      renderWith(small, { 'a.liquid': '{% for i in (1..100) %}{% endfor %}' }, { template: 'a' }),
      /memory alloc limit exceeded/,
    );
    const long = createLiquidEngine({ Liquid, options: { parseLimit: 4 } });
    await assert.rejects(
      renderWith(long, { 'a.liquid': 'too long' }, { template: 'a' }),
      /parse length limit exceeded/,
    );
  });

  it('should read synchronously in Liquid too, through its loader', async () => {
    // liquidjs renders synchronously with existsSync and readFileSync of its
    // file system, which are the loader's too.
    let liquid;
    const engine = createLiquidEngine({ Liquid, configure: (instance) => (liquid = instance) });
    const renderer = createTemplateRenderer({
      engine,
      loader: createMemoryLoader({ 'a.liquid': 'x', 'b.liquid': 'B{{ n }}' }),
    });
    await renderer.render({ template: 'a' });
    assert.strictEqual(liquid.parseAndRenderSync('{% render "b", n: 1 %}'), 'B1');
    assert.throws(() => liquid.parseAndRenderSync('{% render "nope" %}'), /nope/);
    assert.throws(() => liquid.parseAndRenderSync('{% render "../../x" %}'));
    await assert.rejects(liquid.parseAndRender('{% render "nope" %}'), /nope/);
  });

  it('should autoescape, extend and include in Nunjucks through the loader', async () => {
    const engine = createNunjucksEngine({
      nunjucks,
      filters: { shout: (value) => `${value}!` },
      configure: (env) => env.addGlobal('site', 'S'),
    });
    const templates = {
      'emails/welcome.njk':
        '{% extends "layouts/main.njk" %}{% block content %}<p>{{ name | shout }}</p>{% include "./footer.njk" %}{{ site }}{% endblock %}',
      'layouts/main.njk': '<html>{% block content %}{% endblock %}</html>',
      'emails/footer.njk': '<footer>bye</footer>',
    };
    const output = await renderWith(engine, templates, {
      template: 'emails/welcome',
      context: { name: '<Ada>' },
    });
    assert.strictEqual(output.html, '<html><p>&lt;Ada&gt;!</p><footer>bye</footer>S</html>');
    // A missing include stays a missing template, under the error Nunjucks makes.
    const missing = await failureOf(
      renderWith(engine, { 'a.njk': '{% include "nope.njk" %}' }, { template: 'a' }),
    );
    assert.ok(missing instanceof TemplateNotFoundError);
    const syntax = await failureOf(renderWith(engine, { 'a.njk': '{% if %}' }, { template: 'a' }));
    assert.ok(syntax instanceof TemplateRenderError);
    const thrown = await failureOf(
      renderWith(
        engine,
        { 'a.njk': '{{ boom() }}' },
        {
          template: 'a',
          context: {
            boom: () => {
              throw new Error('boom');
            },
          },
        },
      ),
    );
    assert.ok(thrown instanceof TemplateRenderError);
    assert.strictEqual(thrown.phase, 'render');
    assert.throws(() => createNunjucksEngine({}), /needs nunjucks/);
    assert.throws(
      () => createNunjucksEngine({ nunjucks: { Environment: class {} } }),
      /no Template/,
    );
    // Without a cache, Nunjucks keeps no template.
    const uncached = createTemplateRenderer({
      engine,
      loader: createMemoryLoader(templates),
      cache: false,
    });
    assert.match(
      (await uncached.render({ template: 'emails/welcome', context: { name: 'x' } })).html,
      /x!/,
    );
  });

  it('should fail concurrent Nunjucks renders each with their own missing include', async () => {
    // Before: the failures of an environment were one list, cut to the window
    // of each render, so a render took the failure of another one.
    const engine = createNunjucksEngine({ nunjucks });
    const renderer = createTemplateRenderer({
      engine,
      loader: createMemoryLoader({
        'a.njk': '{% include "missing-a.njk" %}',
        'b.njk': '{% include "missing-b.njk" %}',
        'c.njk': '<p>{% include "nope.njk" ignore missing %}</p>',
      }),
    });
    const [a, b] = await Promise.all([
      failureOf(renderer.render({ template: 'a' })),
      failureOf(renderer.render({ template: 'b' })),
    ]);
    assert.ok(a instanceof TemplateNotFoundError);
    assert.ok(b instanceof TemplateNotFoundError);
    assert.deepStrictEqual([a.template, b.template], ['missing-a.njk', 'missing-b.njk']);
    assert.deepStrictEqual(a.tried, ['missing-a.njk']);
    // Before: a missing include failed even with `ignore missing`.
    assert.strictEqual((await renderer.render({ template: 'c' })).html, '<p></p>');
  });

  it('should include and lay out in Eta through the loader, relative to the file', async () => {
    const engine = createEtaEngine({ Eta });
    const templates = {
      'emails/welcome.eta':
        '<% layout("../layouts/main") %><p><%= it.name %></p><%~ include("./footer", it) %><%~ include("/legal") %>',
      'layouts/main.eta': '<html><%~ it.body %></html>',
      'emails/footer.eta': '<footer><%= it.name %></footer>',
      'legal.eta': '<small/>',
    };
    const output = await renderWith(engine, templates, {
      template: 'emails/welcome',
      context: { name: '<Ada>' },
    });
    assert.strictEqual(
      output.html,
      '<html><p>&lt;Ada&gt;</p><footer>&lt;Ada&gt;</footer><small/></html>',
    );
    const missing = await failureOf(
      renderWith(engine, { 'a.eta': '<%~ include("nope") %>' }, { template: 'a' }),
    );
    assert.ok(missing instanceof TemplateNotFoundError);
    const asyncEngine = createEtaEngine({ Eta, async: true });
    const awaited = await renderWith(
      asyncEngine,
      { 'a.eta': '<%= await it.value %><%~ await includeAsync("b", it) %>', 'b.eta': '[b]' },
      { template: 'a', context: { value: Promise.resolve('v') } },
    );
    assert.strictEqual(awaited.html, 'v[b]');
    assert.throws(() => createEtaEngine({}), /needs Eta/);
    assert.throws(() => createEtaEngine({ Eta, async: 'yes' }), {
      code: 'ALX_ERR_INVALID_CONFIG',
      message: /async must be a boolean/,
    });
    assert.throws(() => createEtaEngine({ Eta, options: { views: '/' } }), /views/);
  });

  it('should fail a loader that fails under an engine as a load, naming the template', async () => {
    // Before: the loader's own error, without the template, and under
    // Nunjucks and Liquid a TemplateRenderError, which a queue does not retry.
    const outage = Object.assign(new Error('EMFILE: too many open files'), { code: 'EMFILE' });
    const cases = [
      [createHandlebarsEngine({ handlebars }), 'a.hbs', '{{> b}}', 'b.hbs'],
      [createNunjucksEngine({ nunjucks }), 'a.njk', '{% include "b.njk" %}', 'b.njk'],
      [createLiquidEngine({ Liquid }), 'a.liquid', '{% render "b" %}', 'b.liquid'],
      [createEjsEngine({ ejs }), 'a.ejs', '<%- include("b") %>', 'b.ejs'],
      [createEtaEngine({ Eta }), 'a.eta', '<%~ include("b") %>', 'b.eta'],
      [createMustacheEngine({ mustache }), 'a.mustache', '{{> b}}', 'b.mustache'],
      [createPugEngine({ pug }), 'a.pug', 'include b', 'b.pug'],
    ];
    for (const [engine, name, source, include] of cases) {
      const read = (asked) => {
        if (asked === include) throw outage;
        return asked === name ? { name, source } : undefined;
      };
      const renderer = createTemplateRenderer({ engine, loader: { load: read, loadSync: read } });
      const error = await failureOf(renderer.render({ template: 'a' }));
      assert.ok(error instanceof TemplateLoadError, engine.name);
      assert.deepStrictEqual(
        [error.code, error.template, error.retryable, error.cause],
        ['ALX_ERR_TEMPLATE_LOAD', include, true, outage],
        engine.name,
      );
    }
  });

  it('should take an include that is gone between its lookup and its read for missing', async () => {
    // Without a cache, each read asks the loader: the include is there when
    // the engine looks it up, and gone when it reads it.
    const cases = [
      [createLiquidEngine({ Liquid }), 'a.liquid', '{% render "b" %}', 'b.liquid'],
      [createEtaEngine({ Eta }), 'a.eta', '<%~ include("b") %>', 'b.eta'],
      [createPugEngine({ pug }), 'a.pug', 'include b', 'b.pug'],
    ];
    for (const [engine, name, source, include] of cases) {
      let reads = 0;
      const read = (asked) => {
        if (asked === name) return { name, source };
        if (asked !== include) return undefined;
        reads++;
        return reads === 1 ? { name: include, source: 'b' } : undefined;
      };
      const renderer = createTemplateRenderer({
        engine,
        loader: { load: read, loadSync: read },
        cache: false,
      });
      const error = await failureOf(renderer.render({ template: 'a' }));
      assert.ok(error instanceof TemplateNotFoundError, engine.name);
      assert.deepStrictEqual([error.template, error.tried], [include, [include]], engine.name);
    }
  });

  it('should need a loader with loadSync for an engine that reads synchronously', async () => {
    const loader = {
      load: (name) => (name === 'a.ejs' ? { name, source: '<%- include("b") %>' } : undefined),
    };
    const renderer = createTemplateRenderer({ engine: createEjsEngine({ ejs }), loader });
    const error = await failureOf(renderer.render({ template: 'a' }));
    assert.ok(error instanceof TemplateRenderError);
    assert.match(error.message, /loadSync/);
  });

  it('should take React Email components for templates, each with its subject', async () => {
    const Welcome = ({ name }) => React.createElement('p', null, `Hi ${name}`);
    const engine = createReactEmailEngine({
      render,
      createElement: React.createElement,
      components: {
        welcome: { component: Welcome, subject: ({ name }) => `Welcome, ${name}` },
        'welcome.uk': {
          component: ({ name }) => React.createElement('p', null, `Привіт ${name}`),
          subject: 'Вітаємо',
        },
        plain: Welcome,
      },
    });
    const renderer = createTemplateRenderer({ engine });
    assert.strictEqual(engine.parts, true);
    assert.throws(() => createTemplateRenderer({ engine, layout: 'main' }), /no layout wraps/);
    const en = await renderer.render({ template: 'welcome', context: { name: 'Ada' } });
    assert.match(en.html, /<p>Hi Ada<\/p>/);
    assert.strictEqual(en.text, 'Hi Ada');
    assert.strictEqual(en.subject, 'Welcome, Ada');
    const uk = await renderer.render({
      template: 'welcome',
      context: { name: 'Ada' },
      locale: 'uk',
    });
    assert.deepStrictEqual([uk.subject, uk.locale], ['Вітаємо', 'uk']);
    const plain = await renderer.render({ template: 'plain', context: { name: 'B' } });
    assert.strictEqual(plain.subject, undefined);
    assert.throws(() => createReactEmailEngine({ render }), /createElement/);
    assert.throws(
      () => createReactEmailEngine({ render, createElement: React.createElement }),
      /components/,
    );
    assert.throws(
      () =>
        createReactEmailEngine({
          render,
          createElement: React.createElement,
          components: { a: 1 },
        }),
      /component or \{ component \}/,
    );
    assert.throws(
      () =>
        createReactEmailEngine({
          render,
          createElement: React.createElement,
          components: { a: { component: Welcome, subject: 1 } },
        }),
      /subject of a/,
    );
    // Its text and subject come with its HTML: a variant of them is no template of its own.
    assert.throws(
      () => engine.compile({ component: Welcome }, { name: 'a.text', part: 'text' }),
      /gives its text and subject itself/,
    );
  });

  it('should read the same tree of includes in every engine by one rule', async () => {
    // A bare name from the root, then the partials; /x from the root; ./x and
    // ../x against the template written in, a partial of a partial included;
    // the extensions of the engine added. React Email has no includes: its
    // components import each other; MJML's are those of the engine inside it.
    const hbs = createHandlebarsEngine({ handlebars });
    const cases = [
      [createEjsEngine({ ejs }), '.ejs', (name) => `<%- include("${name}") %>`],
      [hbs, '.hbs', (name) => `{{> "${name}"}}`],
      [
        createMjmlEngine({ mjml2html: (mjml) => ({ html: mjml, errors: [] }), engine: hbs }),
        '.mjml.hbs',
        (name) => `{{> "${name}"}}`,
        '.hbs',
      ],
      [
        createPugEngine({ pug }),
        '.pug',
        (name) => `include ${name}\n`,
        '.pug',
        (text) => `| ${text}\n`,
      ],
      [createLiquidEngine({ Liquid }), '.liquid', (name) => `{% render "${name}" %}`],
      [createNunjucksEngine({ nunjucks }), '.njk', (name) => `{% include "${name}" %}`],
      [createEtaEngine({ Eta }), '.eta', (name) => `<%~ include("${name}") %>`],
      [createMustacheEngine({ mustache }), '.mustache', (name) => `{{> ${name}}}`],
    ];
    for (const [engine, main, include, extension = main, text = (value) => value] of cases) {
      const templates = {
        [`emails/welcome${main}`]: include('header') + include('/legal') + include('./parts/sign'),
        [`partials/header${extension}`]: text('H'),
        [`legal${extension}`]: text('L'),
        [`emails/parts/sign${extension}`]: text('S') + include('./name') + include('../footer'),
        [`emails/parts/name${extension}`]: text('N'),
        [`emails/footer${extension}`]: text('F'),
        [`emails/name${extension}`]: text('wrong'),
        [`name${extension}`]: text('wrong'),
        [`x/broken${main}`]: include('./parts/nope'),
      };
      const renderer = createTemplateRenderer({
        engine,
        loader: createMemoryLoader(templates),
        partials: ['partials'],
      });
      const output = await renderer.render({ template: `emails/welcome${main}` });
      assert.strictEqual(output.html.replace(/\s+/g, ''), 'HLSNF', engine.name);
      const missing = await failureOf(renderer.render({ template: `x/broken${main}` }));
      assert.ok(missing instanceof TemplateNotFoundError, engine.name);
      assert.match(missing.template, /nope/, engine.name);
    }
  });

  it('should bound what each engine keeps by the cache of the renderer', async () => {
    // Before: Handlebars kept every partial in one environment, Nunjucks and
    // Eta every template they included, Liquid 1024, and Mustache 1000 parsed
    // templates by their whole source, whatever cache.maxEntries said.
    const cache = { maxEntries: 2 };
    const includes = ['i1', 'i2', 'i3', 'i4'];
    // Handlebars: a new environment once one holds as many partials.
    const environments = [];
    const hbs = createHandlebarsEngine({ handlebars, configure: (env) => environments.push(env) });
    const partials = createTemplateRenderer({
      engine: hbs,
      loader: createMemoryLoader({
        'a.hbs': '{{> p1}}{{> p2}}',
        'b.hbs': '{{> p3}}',
        'p1.hbs': '1',
        'p2.hbs': '2',
        'p3.hbs': '3',
      }),
      cache,
    });
    assert.strictEqual((await partials.render({ template: 'a' })).html, '12');
    assert.strictEqual((await partials.render({ template: 'b' })).html, '3');
    assert.strictEqual(environments.length, 2);
    // Nunjucks: the cache of its loader.
    let env;
    const njk = createNunjucksEngine({ nunjucks, configure: (made) => (env = made) });
    // An async loader needs asyncEach around an include.
    const sources = { 'a.njk': '{% asyncEach n in names %}{% include n + ".njk" %}{% endeach %}' };
    for (const name of includes) sources[`${name}.njk`] = name;
    const looped = createTemplateRenderer({
      engine: njk,
      loader: createMemoryLoader(sources),
      cache,
    });
    assert.strictEqual(
      (await looped.render({ template: 'a', context: { names: includes } })).html,
      'i1i2i3i4',
    );
    assert.strictEqual(env.loaders[0].cache['i1.njk'], undefined);
    assert.notStrictEqual(env.loaders[0].cache['i4.njk'], undefined);
    // Eta: what it includes, compiled again once dropped.
    let compiles = 0;
    class CountingEta extends Eta {
      constructor(config) {
        super(config);
        const compile = this.compile;
        this.compile = (...args) => {
          compiles++;
          return compile.apply(this, args);
        };
      }
    }
    const eta = createTemplateRenderer({
      engine: createEtaEngine({ Eta: CountingEta }),
      loader: createMemoryLoader({
        'a.eta': '<%~ include("i1") %><%~ include("i2") %><%~ include("i3") %>',
        'i1.eta': '1',
        'i2.eta': '2',
        'i3.eta': '3',
      }),
      cache,
    });
    await eta.render({ template: 'a' });
    const first = compiles;
    assert.strictEqual((await eta.render({ template: 'a' })).html, '123');
    assert.ok(compiles > first);
    // Liquid: an LRU of as many.
    let liquid;
    const liquidEngine = createLiquidEngine({ Liquid, configure: (made) => (liquid = made) });
    await renderWith(liquidEngine, { 'a.liquid': 'x' }, { template: 'a' }, { cache });
    assert.strictEqual(liquid.options.cache.limit, 2);
    await renderWith(liquidEngine, { 'a.liquid': 'x' }, { template: 'a' }, { cache: false });
    assert.strictEqual(liquid.options.cache, undefined);
  });

  it('should parse a Mustache template once, and a partial once per template read', async (t) => {
    // Before: every render parsed the template and its partials again through
    // a cache keyed by their whole source.
    const parse = t.mock.method(mustache.Writer.prototype, 'parse');
    const renderer = createTemplateRenderer({
      engine: createMustacheEngine({ mustache }),
      loader: createMemoryLoader({ 'a.mustache': '{{n}}{{> b}}', 'b.mustache': '[{{n}}]' }),
    });
    for (let n = 0; n < 3; n++) {
      assert.strictEqual(
        (await renderer.render({ template: 'a', context: { n } })).html,
        `${n}[${n}]`,
      );
    }
    assert.strictEqual(parse.mock.callCount(), 2);
    assert.throws(() => createMustacheEngine({ mustache: { Writer: class {} } }), /no Context/);
  });

  it('should inline the CSS with juice and css-inline and fetch nothing', async () => {
    const html =
      '<html><head><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter"><style>p{color:red}</style></head><body><p>x</p></body></html>';
    // Before: css-inline fetched every remote stylesheet on each send and
    // dropped the <link> of the font.
    for (const inliner of [createCssInliner({ inline: juice }), createCssInliner({ inline })]) {
      const inlined = await inliner(html);
      assert.match(inlined, /<p style="color: ?red;?">x<\/p>/);
      assert.match(inlined, /fonts\.googleapis\.com/);
    }
  });
});
