# tests/CLAUDE.md — Tests

The live runs of the channels on real accounts are in
[helpers/e2e/CLAUDE.md](helpers/e2e/CLAUDE.md); what holds for the whole repository is in
[CLAUDE.md](../CLAUDE.md).

## Layout

```
unit/*.test.js        node:test suites, one per area (<subpath>-<module>.test.js for a subpath)
runtime/*.test.js     the package by its name on Node, Bun and Deno, with no mock
types/*.test-d.ts     tsd assertions, one file per entry
consumer/             every entry imported by name under nodenext, for check:consumer
helpers/<sub>/        shared test code of a subpath (fake servers, fixtures builders)
fixtures/<sub>/       static fixtures (certificates; tls/ is a CA and a certificate it issued)
mailpit/ bullmq/ mongodb/ e2e/   the opt-in suites, with their compose files
```

## The suites

- Runner: Node's built-in `node:test` + `node:assert/strict`, in every tier. Suites are
  `describe('Area', () => { it('should …', …) })`: the area a noun (`'Queue'`, `'SesTransport'`,
  `'parseAddress()'`), every `it` title starting with `should` and reading as a sentence with the
  area as its subject. A table of cases is a loop around `it` (or around a `describe` per case,
  as the e2e suites do per provider). Until 2026-11-25 the suites of this repository were flat
  `test('Area: description', …)` calls, and the ported ones `describe`/`it` without `should`;
  both moved to this form with alexiskills 1.1, the ported ones keeping upstream's wording (see
  "Ported suites").
- `pnpm test` passes the glob unquoted (`tests/unit/*.test.js`): the shell expands it on Linux and
  macOS, and Node ≥ 22 expands it itself where cmd.exe does not, so Windows runs every version.
- `tests/unit/bundle.test.js` builds every entry of the exports map with esbuild in memory
  (minified and not) and checks its exports through the result, so the shipped files keep working
  after a consumer's bundler (a serverless function, a single-file deploy).
- `tests/unit/dependencies.test.js` guards "Zero dependencies" of
  [src/CLAUDE.md](../src/CLAUDE.md).
- `tests/unit/scripts.test.js` checks that every entry of the exports map has a budget in
  `scripts/size-budgets.json` and nothing else does, and runs `scripts/size.js --check` with
  budgets it always meets, budgets it never can and a missing one.
- `tests/unit/notes.test.js` keeps the `CLAUDE.md` files true: each in the table of the root one,
  the paths they name in the repository, none past the length it gives it.
- New behavior needs a test that fails without the change. Network transports are tested
  against local fake servers (`tests/helpers/smtp/mock-smtp-server.js` on `node:net`, servers on
  `node:http`) or a stubbed `fetch` (`t.mock.method(globalThis, 'fetch', …)`), never against a
  real provider in `pnpm test`.
- **The channels:** a provider of a channel keeps its requests in `http-client.js`, as an
  email one does, and has a place in the delivery matrix of the channels,
  `tests/unit/delivery-channels.test.js`: the scenarios of `delivery.test.js` (an ambiguous answer
  is `deliveryUnknown` without a retry, `Retry-After`, secrets and recipients redacted) with a
  channel message, `delivery.test.js` checking each subpath with an `http-client.js` against one
  matrix or the other. Webhooks are tested against recorded bodies with their real signatures.

## Ported suites

- **Coverage keeps the gates of the package.** Paths that upstream reached only end to end get
  suites of their own against fakes (`tests/unit/<subpath>.test.js`); `/* c8 ignore */` marks only
  code that is unreachable on Node, each with its reason; code that is dead upstream is removed.
  Upstream tests of a runtime without `AbortSignal.any` are left out with a comment.
- Ported test suites keep upstream's `describe` and the wording of its `it` titles, `should` put
  in front (`'sends a message'` is `'should send a message'`), so they can be compared with
  upyo's. Tests for paths that upstream's suites leave out go into a suite of their own
  (`tests/unit/core.test.js` for `src/core/`), in the style of "The suites".
- Ported suites keep their `describe` and their wording after `should`; `expect` becomes
  `node:assert/strict`, `vi.stubGlobal('fetch')` becomes `t.mock.method(globalThis, 'fetch')`,
  `vi.useFakeTimers` becomes `t.mock.timers`, and `vi.mock('node:http2')` a local h2c server.

## The opt-in suites

- **Opt-in suites**, outside the gates: `tests/mailpit/` (`pnpm test:mailpit`, serial, as the inbox
  is shared; `docker compose -f tests/mailpit/docker-compose.yml up -d` and
  `MAILPIT_SMTP_HOST`/`MAILPIT_API_URL`, plus
  `MAILPIT_SENDMAIL="docker exec -i mailer-mailpit /mailpit sendmail"` for the sendmail case) and
  `tests/e2e/` (`pnpm test:e2e`, each suite skipped until its provider's variables are set; Stalwart
  for JMAP in `tests/e2e/jmap/`; the providers of 1.1 in one table, `providers.e2e.test.js`, which
  also checks that refused credentials are a non-retryable `auth` failure) and `tests/bullmq/`
  (`pnpm test:bullmq`, serial; `docker compose -f tests/bullmq/docker-compose.yml up -d` and
  `BULLMQ_REDIS_URL=redis://localhost:6390`: duplicates, retries after `Retry-After`, priorities,
  delays, a release on close and a Worker without the strategy, on BullMQ itself).
  `pnpm test:stores` runs `tests/mongodb` and `tests/bullmq` and fails without their variables,
  rather than skipping: it is a step of every release (see "Release process" in
  [CLAUDE.md](../CLAUDE.md)), as GitHub CI does not run the stores. The release skill asks for all
  of them before a release.
- **The template engines, BullMQ, ioredis and mongodb are devDependencies** for the tests of
  `./templates`, `./bullmq` and `./mongodb` (the real engines, a fake BullMQ in
  `tests/helpers/bullmq/`, a collection in memory in `tests/helpers/mongodb/`, and tsd against
  the real classes); `src/` requires none of them. `tests/mongodb/` (`pnpm test:mongodb`,
  serial; `docker compose -f tests/mongodb/docker-compose.yml up -d --wait` and
  `MONGODB_URL='mongodb://localhost:27027/?replicaSet=rs0'`) runs the outbox, the audit sink and
  the store on a replica set: transactions committed and aborted, workers of several processes,
  leases, concurrent reserves of a key, the change stream, the plan of the next-due query
  (`explain()`), and the contract of a source (`tests/helpers/queue/source-contract.js`), which
  `pnpm test` also runs on the memory queue and a fake collection, whole and under fairness.

## Platforms

- **The unit suite starts at 22.12.0, not at the floor of `engines`, on purpose** (an exception to
  the CI of `node-tooling-testing`, which runs every suite on the exact floor). On 22.0.0, 374 of
  its 3263 tests fail for its own tools, not for the package: `require()` of the ESM-only `juice` (a
  devDependency of `./templates`'s tests) needs `require(esm)`, which 22.12 turns on;
  `t.mock.method(globalThis, 'fetch', …)` refuses the `fetch` that 22.0 defines as a lazy getter;
  and `mock.timers` of 22.0 throws on `priorityQueuePosition`. The package itself is held to 22.0.0
  by `tests/runtime`, which runs it by its name with no mock (sockets, TLS, `fetch`, a child
  process, HTTP/2) and passes there whole. `engines` stays `>=22.0.0`, the maintainer's choice of
  2026-11-25: raising it would refuse users the package serves. A test that needs a Node of 22.12 or
  later for the package's own code, not for its tools, goes into `tests/runtime` or raises
  `engines`.
- **Platform-dependent tests:** the mock SMTP server takes a client that has gone as no failure:
  a reset (`ECONNRESET`; macOS and Windows send an RST where Linux sends a FIN) and a reply
  written after the client closed (`EPIPE` on Linux, `ECONNABORTED` on Windows), which the 221 to
  `QUIT` can always meet, as `quit()` does not wait for it; macOS reports neither, so only CI
  catches a new one, and Docker (`node:22-bookworm-slim`) reproduces Linux. The JMAP test of a
  401 to a raw message of unknown size, which streams, is `todo` on Node 24 (known upstream bug
  14). `tests/unit/export-parity.test.js` also checks that every d.ts using `AsyncDisposable`
  references `esnext.disposable` itself. Node 22 parses no `await using` (Node 24 does), so no
  file it loads may hold one: a test closes what it opens with `t.after`, and a file with one
  fails whole on Node 22 alone, in CI, never on a Node 24 at hand. A path compared with what the
  loader of `./templates` gives is resolved with `fs.realpathSync.native`, as the plain one keeps
  the short names of Windows (the temporary directory of a runner).
- **`tests/runtime/`** runs the package as a consumer does, by its name, with no mock: every entry
  required and imported by name; SMTP over plain TCP, implicit TLS, STARTTLS and an HTTP CONNECT
  proxy, with DKIM checked by `tests/helpers/mime/verify-dkim.js`; an HTTP provider and
  `fromUrl` on the runtime's own `fetch` (a redirect, a body over 4 MiB, a lost answer); and
  `./sendmail` spawning a shell script (POSIX only). The same files run on Node, Bun and Deno, so
  they use `node:test` and `node:assert/strict` alone, never `t.mock`.
- **Bun and Deno** (`pnpm test:bun`, `pnpm test:deno`) run each file in a fresh global
  (`--parallel`), as `node --test` runs each in a process of its own; in one global, the mocks of
  one file reach the next. Deno 2.9.6 gives every test one mock (`t.mock` is the `mock` of
  `node:test`) and runs no `t.after()` of a test inside a `describe`, only `afterEach`, so a
  method or the timers one test mocked stay mocked for the next: a file whose tests mock either
  calls `restoreMocksAfterEach()` of `tests/helpers/restore-mocks.js` at its top. A TLS server
  reads no SNI as `null` on Deno and `undefined` on Bun (`false` on Node), the JMAP tests of a
  lost answer are skipped on Deno, whose `fetch` sends it again, and the import by name of
  `export-parity` spawns the node CLI, which Deno is not.
- **Bun's TLS (BoringSSL)** takes no self-signed certificate that is not a CA as a root of
  trust, as Node and Deno do, so the tests that pass `ca` use `tests/fixtures/tls`.
