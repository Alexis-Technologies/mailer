// Not ported: the channels of node:diagnostics_channel this package publishes
// on, for the instrumentation of an application to subscribe to, as the
// library profile of node-observability asks beside the logger: the requests
// of the HTTP providers, the runs of the jobs of a queue and the requests a
// webhook verifier takes.  A message is built only for a channel with
// subscribers, and holds no recipient, content, path of a URL or secret.

const diagnostics = require('node:diagnostics_channel');

const DIAGNOSTICS_CHANNELS = Object.freeze({
  httpRequest: 'alexify:mailer:http.request',
  queueJob: 'alexify:mailer:queue.job',
  webhook: 'alexify:mailer:webhook',
});

const channels = Object.freeze({
  httpRequest: diagnostics.channel(DIAGNOSTICS_CHANNELS.httpRequest),
  queueJob: diagnostics.channel(DIAGNOSTICS_CHANNELS.queueJob),
  webhook: diagnostics.channel(DIAGNOSTICS_CHANNELS.webhook),
});

/**
 * Publishes the message `build()` makes, when the channel has subscribers.
 * A subscriber that throws is the application's: Node.js rethrows it on a
 * later tick, and the operation that published goes on.
 *
 * @param channel One of `channels`.
 * @param build Makes the message.
 * @internal
 */
const publish = (channel, build) => {
  if (channel.hasSubscribers) channel.publish(build());
};

module.exports = { DIAGNOSTICS_CHANNELS, channels, publish };
