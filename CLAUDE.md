# CLAUDE.md

Guidance for Claude Code when working in this repository.

The notes are split by where they bite. This file holds what applies to the whole repository; a
folder with a `CLAUDE.md` of its own holds the rules of the code in it, which Claude Code reads when
it reads a file of that folder. A rule lives in one file: the folder of what it is about, or the
nearest folder above all of it. The nearest file wins where two seem to disagree; fix the one that
is wrong. A new file goes into this table (`tests/unit/notes.test.js`).

| File | What it holds |
| --- | --- |
| [src/CLAUDE.md](src/CLAUDE.md) | The code: no build, no dependencies, the contract of a transport and what is kept byte for byte, the providers, the ports and their attribution, the conventions of `src/` |
| [src/internal/CLAUDE.md](src/internal/CLAUDE.md) | The private modules the subpaths share: the request layer, HTTP/2, the `fetch` of Deno |
| [src/internal/channel/CLAUDE.md](src/internal/channel/CLAUDE.md) | The message of a channel: its model and its rules (phone numbers, segments, markup, mentions) |
| [src/smtp/CLAUDE.md](src/smtp/CLAUDE.md) | The SMTP client: its errors, what other clients got wrong |
| [src/mime/CLAUDE.md](src/mime/CLAUDE.md) | The MIME builder and DKIM: what other builders got wrong |
| [src/queue/CLAUDE.md](src/queue/CLAUDE.md) | The queue: drivers and sources, the jobs of email and of the channels, their codes |
| [src/bullmq/CLAUDE.md](src/bullmq/CLAUDE.md) | The BullMQ driver: no fairness between tenants |
| [src/mongodb/CLAUDE.md](src/mongodb/CLAUDE.md) | The outbox, the audit sink and the idempotency store: the types of an injected driver |
| [src/audit/CLAUDE.md](src/audit/CLAUDE.md) | The audit sink, the states and events of a message |
| [src/webhooks/CLAUDE.md](src/webhooks/CLAUDE.md) | Delivery events, an entry per verifier, the mistakes of other verifiers |
| [src/templates/CLAUDE.md](src/templates/CLAUDE.md) | Templates by name: one entry, the loader, the bounds of a render |
| [src/sendmail/CLAUDE.md](src/sendmail/CLAUDE.md) | How the command is found |
| [src/router/CLAUDE.md](src/router/CLAUDE.md) | A channel without a route |
| [tests/CLAUDE.md](tests/CLAUDE.md) | Tests: the suites and their form, ported suites, the opt-in suites, Windows, Bun and Deno |
| [tests/helpers/e2e/CLAUDE.md](tests/helpers/e2e/CLAUDE.md) | The live runs of the channels: the routes, their record, the exempt ones |
| [docs/CLAUDE.md](docs/CLAUDE.md) | The documentation site: the generated comparisons, the brand, the pages |
| [scripts/CLAUDE.md](scripts/CLAUDE.md) | The gates and the generators: the size budgets, the tarball |

Beside them: [ROADMAP.md](ROADMAP.md), the direction and the decisions;
[PLAN-channels.md](PLAN-channels.md), the plan of 2.0 to 2.2, in stages; [BUGS.md](BUGS.md), the
ledgers of the bugs fixed; and [CONTRIBUTING.md](CONTRIBUTING.md).

## What this is

**mailer** (npm package `@alexify/mailer`) is an email library for Node.js, in the place of
Nodemailer, emailjs or Upyo, and for the other channels, made of three parts:

1. **The transport,** ported from upyo 0.7.0: the message model, its own SMTP client, MIME builder
   and DKIM signing, Amazon SES v2 and seven more HTTP providers on `fetch`, JMAP, and the pool,
   retry, mock, OpenTelemetry and logger decorators, one subpath each. 1.1 adds what nodemailer,
   unemail and sently did better: sendmail, an injected `connect` and an HTTP CONNECT proxy for
   SMTP, ten more HTTP providers, attachments from paths and URLs, List-* fields with one-click,
   templates with React Email passed in, and the circuit breaker, rate limit, hooks and tee
   decorators.
2. **A reliability layer on top of it,** which none of the fourteen libraries in
   `docs/comparison.json` has: a persistent queue and outbox, an append-only audit log, one model of
   delivery events, suppression, idempotency and failover between providers. 1.1 has the model of
   delivery events with the verified webhooks of fifteen providers (`./webhooks/<provider>`, an
   entry each since 2.0, over what `./webhooks` shares) and the idempotency decorator
   (`./idempotency`), whose store the outbox of 1.2 implements. 1.2 adds the queue (`./queue`, a
   driver-neutral contract, its worker and a memory queue; `./bullmq`, the BullMQ driver;
   `./mongodb`, the transactional outbox with its audit sink and idempotency store), templates by
   name over nine engines passed in (`./templates`), the audit of the states of a message
   (`./audit`) and the spans and metrics of the worker (`instrumentHandler` of `./otel`). Jobs are
   signed (HMAC) and may be sealed (a codec), their message dropped once done with; sources hold one
   contract (leases, redelivery, fencing, a limit of runs that end unsettled), with tenants in turn
   and a pause per tenant.
3. **The other channels, from 2.0,** on the same reliability layer: SMS and RCS; WhatsApp, Messenger
   and Instagram; Telegram and Viber; Slack, Discord, Microsoft Teams and Google Chat; and push
   (FCM, APNs, Web Push), nineteen providers each through its own HTTP API. One message model
   (`Message` for email, `ChannelMessage` for the others), one queue, one audit, one model of
   delivery events, and in 2.1 one suppression list and one fallback across the channels and email.
   They were planned as the sibling library `@alexify/messenger`, which is not published; its
   comparison and its rules moved here.

It has zero runtime dependencies and runs on Node.js ≥ 22, and on Bun and Deno through their
Node compatibility (see "Platform"; no browser entry).

**Status: 2.0 is the transport, the reliability layer and the channels on it.** The root entry
exports the message model and the transport contract of upyo, with the delivery events of 1.1 and
the contracts of the reliability layer of 1.2 as types; each transport, decorator, driver and helper
is a subpath, and their API is under semver from 1.0.0. The crypto-shredding of the audit,
suppression, the webhooks of the channels and the fallback between them have no API yet; their
direction is in [ROADMAP.md](ROADMAP.md). 2.0 is the major in which names and import paths changed
once.

It is maintained by Alexis Technologies and set up like the sibling libraries
`@alexify/metaschema` and `@alexify/protoarray` (the scaffold follows protoarray's
"chore: set up the repository as an Alexis library" commit). `origin` is
`Alexis-Technologies/mailer`.

Package manager is **pnpm** (pinned in `packageManager`).

## Commands

```bash
pnpm install                       # also links the alexiskills skills into .claude/skills (prepare)
pnpm test                          # node --test tests/unit/*.test.js
pnpm test:runtime                  # tests/runtime: the package by its name, no mock (sockets, TLS, fetch, spawn)
pnpm test:bun                      # tests/unit and tests/runtime on Bun (bun test --parallel)
pnpm test:deno                     # tests/unit and tests/runtime on Deno (deno test --parallel)
pnpm test:mailpit                  # opt-in: tests/mailpit against a local Mailpit (compose file there)
pnpm test:e2e                      # opt-in: tests/e2e against real providers, from env variables
pnpm test:live [route]             # a route of a channel on a real account, recorded for the release
pnpm test:bullmq                   # opt-in: tests/bullmq on BullMQ and Valkey (compose file there)
pnpm test:mongodb                  # opt-in: tests/mongodb on a MongoDB replica set (compose file there)
pnpm test:stores                   # both above, failing (not skipping) without MONGODB_URL and BULLMQ_REDIS_URL
node --test tests/unit/mailer.test.js   # a single file
node --test --test-name-pattern="Bundle" tests/unit/*.test.js   # filter by name
pnpm run test:coverage             # c8 over src/, gated at 98 lines/statements, 90 branches, 100 functions
pnpm run test:types                # tsd: tests/types/*.test-d.ts, one file per entry
pnpm run check:dts                 # tsc --noEmit --strict over the d.ts of every entry
pnpm run check:consumer            # every entry imported by name under nodenext, from ESM and CommonJS
pnpm run check:pack                # the files `pnpm publish` would pack: the exports map, nothing else
pnpm run lint                      # oxlint src tests scripts bench
pnpm run format                    # oxfmt src tests scripts bench (format:check in CI)
pnpm size [--check]                # esbuild bundle sizes; --check gates every entry by scripts/size-budgets.json
pnpm bench [filter] [--json] [--save] [--compare]   # ops/sec harness, manual only; --save writes bench/baseline.json
pnpm docs:comparison               # renders docs/comparison*.json into docs/guide/comparison*.md
pnpm run docs:dev                  # VitePress dev server for docs/ (docs:build, docs:preview)
```

`prepublishOnly` runs lint + format:check + test:coverage + test:runtime + test:types + check:dts +
check:consumer + the size gate + check:pack. CI adds the comparison drift check, the docs build, and
the unit and runtime suites on Bun and Deno. Treat that as the pre-merge gate. There is no build
step.

## Repository layout

```
index.js  index.d.ts   root entry shim + hand-written types
src/
  index.js          public barrel (explicit named exports)
  version.js        the package name and version (OpenTelemetry scope), kept equal to package.json
  core/             the message model and the transport contract of the root entry
  <subpath>/        one directory per subpath: index.js + index.d.ts + its modules
  internal/         private modules shared by subpaths, not in the exports map
tests/              unit/, runtime/, types/, and the opt-in suites
scripts/            the gates and the generators
bench/              zero-dependency ops/sec harness; baseline.json is a snapshot for --compare
docs/               VitePress site (mailerat.vercel.app), not published
  comparison.json   the feature matrix of 14 email libraries (the data of the comparison page)
  comparison-channels.json  the matrix of 11 libraries of SMS, chat apps and push
THIRD_PARTY_NOTICES.md  the notices of the projects ported, and where their code is
ROADMAP.md          the direction, and the decisions it stands on
PLAN-channels.md    the plan of 2.0 to 2.2 (the channels), in stages
BUGS.md             the ledgers of the bugs fixed, of the sources and of the reviews
.claude/skills      a symlink to the alexiskills of node_modules (made by prepare, git-ignored)
```

## Rules for the whole repository

- **No build step and no runtime dependency:** plain CommonJS with hand-written types, drivers
  passed in ([src/CLAUDE.md](src/CLAUDE.md)).
- **Code taken from another project brings its notice:** the header of its file, and its section in
  `THIRD_PARTY_NOTICES.md` (`tests/unit/attribution.test.js`; [src/CLAUDE.md](src/CLAUDE.md)).
  `LICENSE` holds the license of this package alone.
- **New behavior needs a test that fails without the change,** and a bug fixed its entry in
  `BUGS.md`.
- **When behavior changes,** the README, the docs page and the `.d.ts` change with it.
- **These notes never ship:** `src/` is published whole, and `!**/CLAUDE.md` of `files` in
  `package.json` takes them out (`pnpm run check:pack`).

## Platform

Node.js ≥ 22 is the target: `engines` is `>=22.0.0`. CI runs the unit and runtime suites on
22.12.0 (Linux), on the newest 22.x, on 24 and on 26 (Linux and Windows), and `tests/runtime` alone
on the exact floor, 22.0.0 (the `floor` job, Linux).

Bun 1.4.3 and Deno 2.9.6 run the unit suite and `tests/runtime` in CI too, on Linux, through
their Node compatibility; their versions are pinned in `ci.yml` and named in the docs
(getting started), and `engines` names neither. A Deno user imports `npm:@alexify/mailer`. What
differs on them is in [src/internal/CLAUDE.md](src/internal/CLAUDE.md) (`fetch`, HTTP/2),
[src/CLAUDE.md](src/CLAUDE.md) (the permissions of Deno) and [tests/CLAUDE.md](tests/CLAUDE.md).

There is no `browser.js` and no `browser` field: sending from a browser would expose the
credentials, and SMTP needs sockets. `src/` may use `node:*` modules freely. Edge runtimes are not
a target for now; if they become one, the transport over `fetch` and the core would move behind a
separate entry with no `node:*`, and a platform test would enforce it as in protoarray.

## Conventions (oxlint/oxfmt + review)

The style is `js-conventions` of alexiskills, its Library profile (CommonJS, hand-written
`.d.ts`, `node:test` with c8, no runtime dependency). This section is what mailer adds to it or
does otherwise everywhere, and it wins; the rules of the code are in
[src/CLAUDE.md](src/CLAUDE.md), "Conventions".

- Formatting: 2 spaces, single quotes, semicolons, trailing commas, **100 columns**, LF
  (`.oxfmtrc.json`, `.editorconfig`). Lint: `.oxlintrc.json` (shared with protoarray: the explicit
  rule list, plus the `correctness` and `suspicious` categories as errors and `no-console`
  everywhere but `scripts/`, `bench/` and the opt-in suites, `tests/e2e/` and `tests/helpers/`),
  with the rules of alexiskills 1.1 since 2026-11-25: `func-style: expression`, `no-nested-ternary`,
  `max-depth` 4, and `eqeqeq` `always` with `null` included (`===` and `!==` only); `no-void` is
  off, as `return void fn()` is the call-then-return.
- Suppress a rule only for an intentional construct, with a targeted
  `// oxlint-disable-next-line <rule>`; `pnpm lint` fails on a directive that suppresses nothing.
- Conventional Commits (`feat(scope):`, `fix:`, `docs:`, `chore:`, `ci:`, `test:`, `refactor!:`).
  A commit per subpath and per fix: a feature that spans subpaths lands as a commit for each, so
  that a review reads one at a time (the 1.2 commit of four subpaths, 88 files, was not).

## Skills

The skills are [alexiskills](https://alexiskills.vercel.app), `@alexify/metaskills` 1.6.0, a
devDependency: the skills of the Alexis libraries, forked from
[metarhia/metaskills](https://github.com/metarhia/metaskills). All 37 of them are linked, from
the seven packs (`core`, `design`, `library`, `runtime`, `backend`, `security`, `realtime`).
`.claude/skills` is one symlink to `node_modules/@alexify/metaskills/skills`, made by the
`prepare` script (`alexiskills claude`) on every `pnpm install`, a worktree's included, and left
out by `.gitignore`; a skill a `pnpm update` brings appears without a relink. Until 2026-11-25
the directory held seven skills of metarhia/metaskills 1.0.5, `js-conventions` and
`npm-publish` adapted to this repository; what they said of mailer alone is in these notes now.

- **The skills are not edited here.** A change to one goes to `Alexis-Technologies/metaskills`
  and comes back with a release of the package. A skill of this repository's own beside them
  would turn the symlink into a directory of links (the pack mode of the CLI, with a block of its
  own in `.gitignore`), and one named like a skill of the package hides that skill.
- **`js-conventions` and `npm-publish` are the Alexis ones, for every library.** What mailer does
  differently or adds is in these notes: "Conventions", here and in `src/CLAUDE.md`, for the style,
  and "Release process" for the release. `alexis-libraries` describes mailer 1.x and this unreleased
  2.0 to the other repositories; keep it true when a release changes what it says (through the
  package).
- `npm-publish` runs only as `/npm-publish`; the agent does not call it on its own
  (`disable-model-invocation: true`).

**These notes win** if a skill and they ever disagree.

## Release process

Manual, as in the sibling repositories: no workflow publishes, and GitHub CI is not changed for
it. The `npm-publish` skill of alexiskills walks through it step by step; it runs only as
`/npm-publish` (its frontmatter has `disable-model-invocation: true`), and this section wins
where the two differ:

1. Bump `version` in `package.json` and in `src/version.js` (`tests/unit/version.test.js` fails
   while they differ).
2. Turn `## [Unreleased]` in CHANGELOG.md into `## [X.Y.Z] - YYYY-MM-DD` and add its link
   reference.
3. Run the gates no CI runs: `pnpm test:stores` on the compose files of `tests/mongodb` and
   `tests/bullmq`; `pnpm test:bun` and `pnpm test:deno` where they are installed; the bench of the
   outbox (`MONGODB_URL=… node bench/outbox.js`) when the outbox changed; and, as before,
   `pnpm test:mailpit` and the `pnpm test:e2e` suites of the providers that changed. **From 2.0 a
   new provider is released only after a live run of every route it has** (a channel, and a way of
   signing in where there are two) on a real account: one without it leaves the exports map, the
   docs and the CHANGELOG of the release, and ships in a later minor once it has run (adding a
   provider is additive). `pnpm test:live <route>` runs one; a route is exempt only by the
   maintainer's decision ([tests/helpers/e2e/CLAUDE.md](tests/helpers/e2e/CLAUDE.md) has the list).
   A source in `THIRD_PARTY_NOTICES.md` that no shipped file names leaves it before the release
   (`attribution.test.js` fails on one).
4. Commit (`chore(release): X.Y.Z`), merge into `main` (a squash merge, as #2 and #3), then tag
   `vX.Y.Z` on the commit of `main`, never on the feature branch.
5. Run `pnpm run release` (`scripts/check-live-runs.js`, which fails while a route of a provider of
   the exports map has no live run recorded and is not exempt, then `pnpm publish`, gated by
   `prepublishOnly`, which includes the size gate and the tarball check; `publishConfig.access` is
   public).

What mailer adds to the steps of the skill:

- **Gates (its step 1).** `prepublishOnly`, then what CI runs and `prepublishOnly` does not: the
  comparison drift check (`pnpm docs:comparison` and `git diff --exit-code` of the two pages),
  `pnpm docs:build`, and the unit and runtime suites on Bun and Deno; then step 3 above.
  `pnpm outdated` and `pnpm audit` are about the devDependencies only: the package has no
  runtime dependency.
- **Docs (its step 5).** `docs/public/llms.txt` holds the key facts (entries, Node.js version,
  transports and providers); `docs/comparison*.json` change with a feature a comparison tracks,
  and their tables are regenerated, never edited; `SECURITY.md` keeps its threat model true when
  a transport, a provider or a security default changed.
- **Publishing (its step 8).** `pnpm run release` rather than a bare `pnpm publish`, on purpose:
  the check of the live runs is what holds a provider of a channel to its e2e suite, and it is
  not in `prepublishOnly`, which is also the gate of a merge (see "Commands") and would fail
  there until every provider has run. It ends in `pnpm publish`, never `npm publish`. The
  check of `scripts` the skill makes since alexiskills 1.2.0, which asks to remove a `release`
  script that publishes, does not apply here: `release` stays, as the one way to publish that
  runs the check of the live runs.
