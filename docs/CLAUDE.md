# docs/CLAUDE.md — The documentation site

What holds for the whole repository is in [CLAUDE.md](../CLAUDE.md).

VitePress in `docs/`, deployed to Vercel (`vercel.json`) at `mailerat.vercel.app`. It is not
published to npm, and lint/format do not cover it.

- Only `docs/index.md` has frontmatter; links between pages are absolute and extensionless.
- `ignoreDeadLinks` is off, so `pnpm docs:build` failing on a dead link is a feature.
- The nav version label is read from `package.json`.
- **The comparison pages are generated.** `docs/guide/comparison.md` (the email libraries) and
  `docs/guide/comparison-channels.md` (the libraries of SMS, chat apps and push) hold the prose;
  the table between `<!-- comparison:start -->` and `<!-- comparison:end -->` of each is rendered
  by `pnpm docs:comparison` from `docs/comparison.json` and `docs/comparison-channels.json`
  (`legend`, `groups[].rows[]`, `libraries[].cells[rowId] = { mark, text, note? }`). Edit the
  data, never the table; CI fails on a diff of either. The first library of each is
  @alexify/mailer itself (this repository, with 🔜 for the roadmap), which `custom.css` tints in
  the brand teal as the second column and pins beside the features from 768px up; keep its cells
  true to the code when behavior changes, and turn a 🔜 of the channels into ✅ only for what is
  done. The pages take the full width through `.VPDoc:has(.ml-matrix)` in `custom.css`. The
  findings in cells come from reading the code (for the channels, the packages as published on
  npm as of 2026-10-22, moved from messenger) and, except for emailjs, were not reproduced; the
  pages say so, and a bug claim should be reproduced before it is made stronger.
- The brand is a teal "envelope" mark (`#0D6B63`, `#4CC2B5` on dark; a placeholder until a final
  logo): `docs/public/logo-mark*.svg`, `favicon.svg` (follows `prefers-color-scheme`),
  `favicon.png` and `logo.png` (the 1200×630 og:image, rendered from SVG with `rsvg-convert`).
- **The guides of upyo are adapted, not generated:** `docs/messages/` (compose, attachments,
  calendar, MIME) and `docs/transports/` (one page per subpath, plus custom transports), with
  examples in CommonJS on `@alexify/mailer/<subpath>`. `/transports/logger` is new (pino-like
  logger) and `/transports/otel` passes the providers in. The pages of 1.1 are new:
  `/messages/render`, `/guide/webhooks`, a page per provider and decorator, and Bun and Deno in
  getting started. Those of 1.2 are `/guide/queue`, `/guide/outbox`, `/guide/audit`,
  `/messages/templates` and `/transports/bullmq` (a "Reliability" group). One sidebar (`guide`
  in `config.mts`) covers the guide, the messages, the transports and the decorators.
- When behavior changes, update README and the matching docs page together. Keep example outputs in
  the docs true to the code.
- **This file is not a page:** `srcExclude` of `config.mts` leaves every `CLAUDE.md` out of the
  site.
