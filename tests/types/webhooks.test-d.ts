import { expectError, expectType } from 'tsd';
import {
  WebhookVerificationError,
  createMemoryReplayStore,
  type ReplayState,
  type ReplayStore,
  type WebhookVerificationReason,
} from '../../src/webhooks/index.js';

const store: ReplayStore = createMemoryReplayStore({ maxEntries: 100, now: Date.now });
const error = new WebhookVerificationError('seen', { reason: 'replay' });
expectType<WebhookVerificationReason>(error.reason);
expectType<number>(error.statusCode);
new WebhookVerificationError('held', { reason: 'pending', statusCode: 503, cause: error });
// The error takes (message, options), not the reason first, and has no `status`.
expectError(new WebhookVerificationError('replay', 'seen'));
expectError(new WebhookVerificationError('held', { reason: 'pending', status: 503 }));
expectType<ReplayState | Promise<ReplayState>>(store.reserve('id', 30_000));
expectType<ReplayState | Promise<ReplayState>>(store.reserve('id', 30_000, 'token'));
expectType<void | Promise<void>>(store.commit('id', 60_000, 'token'));
expectType<void | Promise<void>>(store.release('id', 'token'));
const shared: ReplayStore = {
  reserve: async () => 'reserved' as const,
  commit: async () => {},
  release: async () => {},
};
expectError<ReplayStore>({ add: () => true });
