# Templates by name

`@alexify/mailer/templates` renders a template by its name, with the engine you
already use: EJS, Handlebars, Pug, MJML, Liquid, Nunjucks, Eta, Mustache or
React Email. The package has no engine of its own and depends on none of them:
you pass the engine in, and the adapter reads its templates through a loader,
caches what it compiles, applies a layout, inlines the CSS, gives the subject
from the template, and derives the text from the HTML.

A template renderer is a [`Renderer`](/messages/render) of `./render`, so
`renderContent` and `renderFields` take it, and so does the worker of the
[queue](/guide/queue).

## Quick start

```js
const path = require('node:path');
const ejs = require('ejs');
const { createMessage } = require('@alexify/mailer');
const { renderFields } = require('@alexify/mailer/render');
const {
  createEjsEngine,
  createFileLoader,
  createTemplateRenderer,
} = require('@alexify/mailer/templates');

const templates = createTemplateRenderer({
  engine: createEjsEngine({ ejs }),
  loader: createFileLoader({ dir: path.join(__dirname, 'emails'), extensions: ['.ejs'] }),
  layout: 'layouts/letter',
  globals: { appUrl: 'https://app.example.com' },
});

const { subject, content } = await renderFields(templates, {
  template: 'reset-password',
  context: { name: user.name, url },
  locale: user.locale,
});
const message = createMessage({ from: 'no-reply@example.com', to: user.email, subject, content });
```

`emails/reset-password.ejs`:

```ejs
---
subject: Reset your password, <%= name %>
---
<p>Hi <%= name %>,</p>
<p><a href="<%= url %>">Choose a new password</a></p>
```

`emails/layouts/letter.ejs`, with the header and footer every letter shares:

```ejs
<html>
  <body>
    <img src="<%= appUrl %>/logo.png" alt="">
    <%- body %>
    <footer>…</footer>
  </body>
</html>
```

`render()` gives `{ html, text, subject, template, locale }`: the text is
derived from the HTML unless a text template is there, and `template` names the
file the message came from. The renderer derives the text itself, so
`autoText: false` of `renderFields` leaves it; give `autoText: false` to the
renderer instead.

## Names, variants and locales

A template is asked for by a **name**, never a path: `welcome`,
`auth/reset-password`. A name has no `..`, no leading `/` and no `\`; the file
loader also reads nothing a symbolic link leads out of its directory to.

Each part of a message may have a file of its own, next to the HTML:

| File | Part |
| --- | --- |
| `welcome.hbs` | the HTML |
| `welcome.text.hbs` | the text, in place of the one derived from the HTML |
| `welcome.subject.hbs` | the subject, when the front matter gives none |
| `welcome.uk.hbs`, `welcome.uk.text.hbs`, … | the same in Ukrainian |

A locale is looked up with its subtags dropped one by one, then
`defaultLocale` the same way, then the template without a locale: `uk-UA` reads
`welcome.uk-UA.hbs`, `welcome.uk.hbs`, then `welcome.hbs`. The text and subject
are taken at the locale the HTML was found at, so that a Ukrainian body never
goes with an English subject. `variantName(template, { locale, part })` names
the variants another way.

When the locale comes from a user, name the locales your templates are written
in: with `locales: ['en', 'uk']`, `uk-UA` is looked up as `uk` and any other
locale as none, so that a made-up tag reads no template and keeps no entry of
the cache of its own.

A name with the extension of an engine (`welcome.hbs`) is that engine's alone;
without one, the engines are tried in their order.

## Front matter

A template may start with its subject and layout:

```hbs
---
subject: "Welcome, {{name}}"
layout: layouts/marketing
---
<p>…</p>
```

The subject is rendered with the template's engine and context, its entities
decoded and its whitespace collapsed. `layout: none` renders the template
without the renderer's `layout`. Any other key is an error, so a typo does not
pass unnoticed. `frontMatter: false` reads none.

## Layouts, partials and includes

`layout` names the layout of every HTML template; it is rendered with the
context and `body`, the HTML of the template, raw. A layout has no layout of
its own. Engines that have layouts of their own (Pug's `extends`, Nunjucks's
and Liquid's blocks, Handlebars partial blocks, Eta's `layout()`) keep them.
A React Email template gives its HTML whole, so a renderer with a `layout`
refuses the React Email engine, rather than send its messages without it.

Every include, partial and layout an engine reads goes through the loader of
the renderer, by one rule, the same in every engine:

- `/x` is read from the root of the loader;
- `./x` and `../x` against the template it is written in, a partial of a
  partial included, where EJS, Mustache and Pug would tell otherwise;
- any other name from the root, then from each directory of `partials`;
- the extensions of the engine are tried when the name has none of them, then
  the name as it is.

A name that leads out of the root is not found. React Email has no includes:
its components import each other. MJML's are those of the engine inside it.

## Engines

::: v-pre

Each engine takes the module of its package; what the adapter sets itself (the
file name includes are read by, the cache, a file system) is refused as an
option rather than accepted and ignored.

| Engine | Made with | Extensions | Escapes by default |
| --- | --- | --- | --- |
| EJS | `createEjsEngine({ ejs: require('ejs'), options: { async } })` | `.ejs` | `<%= %>`; `<%- %>` is raw |
| Handlebars | `createHandlebarsEngine({ handlebars, helpers, configure })` | `.hbs`, `.handlebars` | `{{ }}`; `{{{ }}}` is raw |
| Pug | `createPugEngine({ pug, options: { doctype } })` | `.pug` | `#{}`, `=`; `!{}` is raw |
| MJML | `createMjmlEngine({ mjml2html: require('mjml'), engine })` | `.mjml`, or `.mjml` before the engine's | — |
| Liquid | `createLiquidEngine({ Liquid: require('liquidjs').Liquid, filters })` | `.liquid` | yes (`outputEscape: 'escape'`); `\| raw` |
| Nunjucks | `createNunjucksEngine({ nunjucks, filters, configure })` | `.njk`, `.nunjucks` | yes (`autoescape`) |
| Eta | `createEtaEngine({ Eta: require('eta').Eta, async })` | `.eta` | `<%= %>`; `<%~ %>` is raw |
| Mustache | `createMustacheEngine({ mustache, tags })` | `.mustache` | `{{ }}`; `{{{ }}}` is raw |
| React Email | `createReactEmailEngine({ render, createElement, components })` | — | JSX |

Several engines go into one renderer with `engines: [...]`, chosen by
extension, the longest first.

Output is escaped, and no option of an engine turns that off unless the engine
is given `allowUnescaped: true`: Handlebars `noEscape`, Nunjucks `autoescape:
false`, a Liquid `outputEscape` other than `'escape'`, Eta `autoEscape: false`
or an `escapeFunction`, and an EJS `escape` throw a `TypeError` without it.
The raw tags of each engine (`{{{ }}}`, `<%- %>`, `| raw`, `| safe`) stay
yours to use where a value is HTML you trust.

Some engines behave a little differently here than they do on their own:

- **Handlebars** gets an environment per renderer (`handlebars.create()`), so
  its helpers and partials stay out of the global one. The partials a template
  names are read when it is compiled. A dynamic partial (`{{> (name)}}`) has to
  be registered in `configure`.
- **Liquid** escapes output by default, where liquidjs escapes nothing unless
  told. It reads own properties only.
- **Mustache** fails on a partial that is not there, where it renders nothing,
  and reads `./x` against the partial it is written in, which Mustache does
  not tell. Its writer, and the cache of what it parsed, are per renderer and
  bounded: a template is parsed once, as it is compiled, and a partial once
  per template read, where Mustache keeps what it parses by the whole source.
- **MJML** renders after the engine inside it (`.mjml.hbs`), once the layout is
  applied, so the layout of an MJML template is MJML too. A static `.mjml` is
  rendered once. What MJML finds wrong under `validationLevel: 'soft'` goes to
  `onErrors`, or to a warning (`MAILER_TEMPLATE_MJML`: to the engine's `logger`,
  a process warning without one, none with `logger: false`); `'strict'` fails the
  render. `mj-include` reads files itself, unchecked, so it is off unless
  `includes: true`. Use the engine's partials instead.
- **React Email**: its templates are its components, by name (`welcome.uk` for
  a locale), each with its subject:

  ```js
  const engine = createReactEmailEngine({
    render: require('@react-email/render').render,
    createElement: require('react').createElement,
    components: {
      welcome: { component: Welcome, subject: ({ name }) => `Welcome, ${name}` },
    },
  });
  const templates = createTemplateRenderer({ engine });
  ```

:::

## Who may write a template

A template is code that runs in your process, so who writes it decides the
engine. The context is data in every engine, escaped on output; what differs
is what a template itself can do.

| Engine | A template | Templates a tenant writes |
| --- | --- | --- |
| EJS, Eta | compiles to JavaScript: `<% %>` runs any code, with the rights of the process | no |
| Pug | compiles to JavaScript: `- code` lines and `#{}` run any code | no |
| Nunjucks | compiles to JavaScript and is no sandbox: its own guide calls user-defined templates unsafe, and known escapes reach `Function` through the values a template sees | no |
| React Email | is a component, code of yours | no |
| MJML | is the engine inside it; `mj-include` reads files, so it stays off | as that engine |
| Handlebars | is logic-less: it calls the helpers you register and reads own properties only | yes, with helpers you trust and `knownHelpersOnly` |
| Mustache | is logic-less | yes |
| Liquid | was made for templates users write; parse, render and memory limits are on by default here (`parseLimit` 1 MiB, `renderLimit` 1000 ms, `memoryLimit` 1e8) | yes, the one to choose |

The subject of a front matter is compiled by the same engine as the template,
under the same rules: a tenant who writes the subject writes a template.

For templates a tenant writes, keep the bounds of the renderer on: the
includes a render reads, the size of its output, and its timeout (see
[Bounds](#bounds)). A loop of a template that never yields can be stopped by
none of them, only by the engine: Liquid's `renderLimit` is checked as it
renders.

## CSS

```js
const templates = createTemplateRenderer({
  engine,
  loader,
  inlineCss: createCssInliner({ inline: require('juice').default }),
  // or: createCssInliner({ inline: require('@css-inline/css-inline').inline })
});
```

The CSS is inlined after MJML and before the text is derived. The inliner is
given `{ loadRemoteStylesheets: false, keepLinkTags: true }` under your
options, so css-inline fetches no stylesheet on a send and keeps the `<link>`
of a web font for the mail clients that read it; juice fetches nothing itself.
css-inline drops `<style>` blocks, and with them `@media` queries, unless
`keepStyleTags: true`.

## Caching

Each template is read and compiled once, the least recently used of
`cache.maxEntries` (1000) dropped first; renders of a template not yet compiled
wait for the one compile. A template that is missing or fails is not kept, so
one deployed later is found. `clear()` forgets everything; `cache: false`
reads and compiles on every render, for development.

EJS compiles an include as it renders, so it keeps the compiled include in
`ejs.cache`, which the whole process shares, by file name. The engine names
each one by its template and its renderer (`emails/footer.ejs#3`), so that two
renderers share none, keeps as many as `cache.maxEntries`, and forgets them at
`clear()`. `ejs.cache` keeps whatever else the process compiles with
`cache: true` without a bound; give it one with an LRU, as EJS documents:

```js
const { LRUCache } = require('lru-cache');
ejs.cache = new LRUCache({ max: 500 });
```

On Node 24 (Apple M3 Max), 2000 renders of a template with three includes, one of
them nested, took 125 ms when every include was compiled on each render, and
50 ms with them kept; EJS still checks the disk for each relative include it
is asked for, which takes most of what is left.

## Bounds

A render is bounded, so that a template, or a context, that runs away fails
the render rather than the process:

| Option | Default | Bounds |
| --- | --- | --- |
| `maxIncludes` | `10000` | the includes, partials and layouts an engine looks up in one render |
| `maxIncludeDepth` | `32` | a chain of includes, each written in the one before |
| `maxOutputBytes` | 10 MiB | the HTML, the text and the subject, each in bytes of UTF-8, after each step |

Each takes `Infinity` for no bound, and going past one is a
`TemplateRenderError`. The includes are counted as an engine runs
synchronously: those EJS, Eta and Mustache look up as they render, and those
Pug and Handlebars look up as they compile, until their first await. The depth
is counted where the engine names the template an include is written in (EJS,
Eta, Handlebars); a partial that names itself is no deeper for it. The file loader reads no template over its `maxBytes` (1 MiB).

## Timeouts and aborts

A render takes `renderTimeoutMilliseconds` (30000) at most; then it fails with
a `TemplateRenderError` of phase `timeout`, which is retryable, as what it
waited for, a loader or an async helper, may answer on another attempt. A read
or a compile still pending then is not kept: the next render makes it anew,
rather than wait for one that hangs, and the loader is told to stop through
the `signal` of `load(name, { signal })`.

`render({ template, context, locale, signal })` stops at the abort of
`signal`, rejecting with its reason, as the worker of the queue passes it when
it shuts down. With the cache on, a read or a compile that other renders wait
for goes on for them; without it, the reads are the render's own, and the
loader is given its signal.

Neither can stop a template that loops without ever awaiting: JavaScript runs
it to its end. Liquid's `renderLimit` (on by default) is checked as it
renders; with the other engines, keep such templates out of the hands of
those who could write one (see [who may write a template](#who-may-write-a-template)).

## Logging

Given a pino-like `logger`, the renderer tells at `debug`, with
`component: 'templates'`, each compile (`templates.compiled`: `template`,
`engine`, `part`, `durationMs`) and each render (`templates.rendered`:
`template`, `requested`, `locale`, `engine`, `durationMs`, and `cache`, `miss`
when the render resolved or compiled a template itself, `hit` when it found
them kept). A record is built only when the logger writes `debug`.

## Errors

| Thrown | When | `retryable` |
| --- | --- | --- |
| `TemplateNotFoundError` (`ALX_ERR_TEMPLATE_NOT_FOUND`) | no template, include, partial or layout; `tried` lists the names looked up | `false` |
| `TemplateRenderError` (`ALX_ERR_TEMPLATE_RENDER`) | syntax, a helper that threw, MJML under `strict`, the inliner; `phase`, `engine`, `cause` | `false` |
| `TemplateLoadError` (`ALX_ERR_TEMPLATE_LOAD`) | the loader failed (`EMFILE`, a database timeout); `template` names what it read, `cause` is its error | `true`; unset for a bug of the loader (`TypeError`…) |
| `MailerTypeError` (`ALX_ERR_INVALID_ARGUMENT`, `ALX_ERR_INVALID_CONFIG`), `MailerRangeError` (`ALX_ERR_NOT_ALLOWED`, `ALX_ERR_LIMIT_EXCEEDED`), and Intl's `RangeError` | a name that is not one, a bad locale or context, a template out of its directory, includes over `maxIncludes` | — |

Each of the three tells what a worker needs without reading its message:
`phase`, the step that failed (`resolve`, `front-matter`, `compile`, `render`,
`layout`, `finish`, `inline-css`); `engine`; `template`, the template that
failed as its loader names it (`welcome.uk.hbs`, or a partial of it); and
`requested` and `locale`, what the render was asked for.

The queue fails a job at once on the first two and the last, and retries an
outage of the loader. An engine that wraps what a loader threw in its own error
(Nunjucks, Liquid) does not hide it: the error of ./templates is found among its
causes and thrown as it is.

## Migrating from @nestjs-modules/mailer

| @nestjs-modules/mailer | @alexify/mailer/templates |
| --- | --- |
| `template: { dir, adapter }` | `createTemplateRenderer({ loader: createFileLoader({ dir }), engine })` |
| `new EjsAdapter()` | `createEjsEngine({ ejs })` |
| `new HandlebarsAdapter(helpers)` | `createHandlebarsEngine({ handlebars, helpers })` |
| `new PugAdapter()` | `createPugEngine({ pug })` |
| `new MjmlAdapter('handlebars')` | `createMjmlEngine({ mjml2html, engine: createHandlebarsEngine({ handlebars }) })` |
| `options.partials.dir` | `partials: ['partials']` |
| `inlineCssEnabled`, `inlineCssOptions` | `inlineCss: createCssInliner({ inline, options })` (off by default) |
| `template: path.resolve(dir, 'welcome')` | `template: 'welcome'`: a name, never a path |
| `subject` in the code of the sender | `subject` in the front matter, per locale |

What changes in behavior:

- a bare Pug include (`include footer`) is read from the root, then the
  directories of partials, as in every engine here, where Pug reads it against
  the file: write `include ./footer` for that;

- a failed CSS inlining rejects once, where the callback was called twice;
- an async EJS template that throws rejects, where its promise rejected unheard
  and the send hung;
- the error of the engine inside MJML reaches you, a static MJML renders, and
  what MJML finds wrong is told;
- Handlebars helpers and partials stay in the renderer, and partials are read
  once, not on every send;
- Pug's locals are the context alone, never mixed with its options;
- no stylesheet is fetched on a send;
- every message has a text part.
