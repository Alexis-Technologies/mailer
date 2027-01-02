# tests/helpers/e2e/CLAUDE.md — The live runs of the channels

`pnpm test:live <route>` and the gate of a release, `scripts/check-live-runs.js`, over the routes of
this folder. The rule that a provider ships only after its live run is in
[CLAUDE.md](../../../CLAUDE.md), "Release process".

## Routes

Each way a provider sends a channel (WhatsApp of `./meta`, the bot and the webhook of `./slack`) is
a route of `tests/helpers/e2e/routes.js`, which `tests/e2e/channels.e2e.test.js` runs, skipped until
its variables are set. A route with tests of its own (`cases`) has a file beside it, as
`telegram.js`: they read what the provider answered (`captureAnswers`), not the receipt alone. Web
Push runs by itself in the Chrome and the Firefox of the machine (`browsers.js`), whose service
worker gives back what it decrypted; Safari is opened by hand. FCM (`fcm.js`) runs in that Chrome
too, from the key of a Firebase project alone. APNs (`apns.js`) runs to an app it builds for a
simulator of Xcode (`push-receiver.js`), which APNs gives a real token of its sandbox. WhatsApp
(`meta.js`) goes from the test number of a Meta app, whose token runs out in hours (the run asks for
another); what arrived is told by the webhook events of the app's page alone, as an answer is
`accepted`. `tests/unit/scripts.test.js` fails on a channel a provider's d.ts takes that no route
runs.

## A run and its record

`pnpm test:live <route>` runs one, its variables kept in `.env.e2e`, which git ignores, and records
it in `tests/e2e/live-runs.json` (`{ "<route>": { result: 'pass', date, version, commit, tests } }`)
once `src/` has no change left to commit; a run that fails takes its record back.
`node scripts/provider-places.js <subpath>` lists where a provider to take out is.

## Exempt routes

A route is exempt only by the maintainer's decision, its reason in the `exempt` of the route, its
docs page, the known issues and the CHANGELOG saying that it is untested live
(`tests/unit/scripts.test.js` holds the list):

- RCS through Twilio (2026-12-31): a paid account and an RCS sender, and no RCS of Twilio in
  Ukraine;
- Sinch (2026-12-31): its sign-up refused the maintainer's phone number;
- AlphaSMS (2026-12-31): SMS takes a signature approved for a registered business, Viber a contract
  and 200 euros a month at least;
- SMS Club (2026-12-31): the maintainer has no account of it;
- RBM (2027-01-02): Google registers a company alone as a partner;
- Viber (2027-01-02): a bot on commercial terms alone, 100 euros a month.
