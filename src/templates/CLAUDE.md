# src/templates/CLAUDE.md — Templates by name

Nine engines, all passed in. The rules that span the subpaths are in
[src/CLAUDE.md](../CLAUDE.md).

- **One `./templates` entry, not one per engine.** The nine adapters weigh under a kilobyte
  each, the engines are passed in, and the core (loaders, variants, front matter, cache) is most
  of the entry, as the verifiers of `./webhooks` are of theirs.
- **Templates are named, never pathed, and read through the loader.** No engine reads a file
  itself: includes, partials and layouts go through the renderer's loader, which holds them to
  its root; the one exception, MJML's `mj-include`, is off unless asked for.
- `let current` at the top of `src/templates/includes.js` is the one mutable reference of a
  module: the bounds of the render whose engine runs now, set and restored around each
  synchronous call of an engine, a dynamic scope rather than state, which `AsyncLocalStorage`
  would carry past an `await` where no render is running.
