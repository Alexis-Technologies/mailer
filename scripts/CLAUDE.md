# scripts/CLAUDE.md — The gates and the generators

What holds for the whole repository is in [CLAUDE.md](../CLAUDE.md).

## Layout

```
size.js             bundle-size report; --check gates each entry of the exports map
size-budgets.json   the min+gzip budget of each entry in KB (the root, and each subpath on top)
check-dts.js        tsc --strict over the d.ts of every entry of the exports map
check-consumer.js   every entry imported by the name of the package, from ESM and CommonJS
check-pack.js       the tarball holds every file of the exports map and nothing outside `files`
check-live-runs.js  every channel of every provider of the exports map has a live run recorded
live-run.js         runs a route of a channel live, asking for its variables, and records it
provider-places.js  where a provider is, to take out of a release that leaves it
test-stores.js      the suites of MongoDB and BullMQ, failing without their variables
comparison.js       renders each docs/comparison*.json into its page of docs/guide/
```

## Rules

- **Size budgets** (`scripts/size-budgets.json`, min+gzip KB, the root alone and each subpath on
  top of it) are raised in the commit whose change needs the room, never in one of their own, by
  the smallest half-KB step that passes, and that commit's message says what took it. A budget is
  lowered when its entry falls a whole KB under it. The root is in the bundle of every subpath, so
  it grows only for the contract they share; what one subpath needs stays in that subpath.
- `pnpm pack` runs `prepare` too, so `scripts/check-pack.js` packs with
  `--config.ignore-scripts=true`, whose JSON would otherwise follow the output of the link.
