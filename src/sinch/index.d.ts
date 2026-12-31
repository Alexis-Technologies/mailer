// Not ported: the types of ./sinch, a transport of SMS over the Conversation
// API of Sinch.

import type {
  Receipt,
  SmsMessage,
  TransportDependencies,
  TransportOptions,
  VerifiableTransport,
} from '../../index.js';

/** A region of the Conversation API of Sinch, that of its app. */
export type SinchRegion = 'us' | 'eu' | 'br';

/**
 * The options of {@link SinchTransport}.
 */
export interface SinchConfig extends TransportDependencies {
  /** The project of the account. */
  readonly projectId: string;
  /** The app of the Conversation API, with an SMS channel. */
  readonly appId: string;
  /** The access key of the project, exchanged for a token held until it nears its end. */
  readonly keyId: string;
  readonly keySecret: string;
  /** The region the app was made in. @default "us" */
  readonly region?: SinchRegion;
  /** @default "https://<region>.conversation.api.sinch.com" */
  readonly baseUrl?: string;
  /** @default "https://auth.sinch.com/oauth2/token" */
  readonly tokenUrl?: string;
  /** The sender of an SMS without `from`, else the default one of the channel. */
  readonly from?: string;
  /** The URL the delivery receipts of the messages go to, in place of the app's. */
  readonly callbackUrl?: string;
  /**
   * The time a request may take, in milliseconds; 0 or `Infinity` for none.
   * @default 30000
   */
  readonly timeout?: number;
  /**
   * Retries of a request Sinch did not take: a 429, a 5xx, or a connection
   * never made.  Never after a timeout or a lost answer: that receipt is of
   * unknown delivery.
   * @default 3
   */
  readonly retries?: number;
  /** The sends of `sendMany()` at once. @default 10 */
  readonly concurrency?: number;
  /** Header fields added to every request. */
  readonly headers?: Readonly<Record<string, string>>;
  /** The clock of the expiry of an SMS. @default Date.now */
  readonly now?: () => number;
}

/**
 * A transport of SMS over the Conversation API of Sinch
 * (`/v1/projects/<projectId>/messages:send`).  An SMS goes from its `from` or
 * the transport's (`SMS_SENDER`), `expiresAt` its `ttl` within the three days
 * Sinch keeps an SMS, a `high` priority its fast queue, the correlation id its
 * `message_metadata`, which its delivery receipts give back; `payload` holds
 * the fields of the request over those (`channel_properties`, merged beside
 * the sender, `processing_strategy`), but the app, the recipient and the
 * message, whose text is of 2000 characters at most.
 *
 * Untested live: it is written from the documentation of Sinch.
 *
 * The SMS API of a service plan (`servicePlanId`, `apiToken`) is not used: since
 * its end of sale on 15 April 2026 it is for existing integrations only.
 *
 * The receipt says `state: 'accepted'`, the id of the message its id, and the
 * segments `countSegments` counts, as Sinch tells none.  An error is told by
 * its status (400 `validation`; 401 `auth`; 403 and 404 `configuration`; 429
 * `rate-limit`).
 *
 * @example
 * ```js
 * const { SinchTransport } = require('@alexify/mailer/sinch');
 * const sinch = new SinchTransport({ projectId, appId, keyId, keySecret, region: 'eu' });
 * ```
 */
export declare class SinchTransport implements VerifiableTransport<'sinch', SmsMessage> {
  readonly id = 'sinch';
  constructor(config: SinchConfig);
  send(message: SmsMessage, options?: TransportOptions): Promise<Receipt<'sinch'>>;
  sendMany(
    messages: Iterable<SmsMessage> | AsyncIterable<SmsMessage>,
    options?: TransportOptions,
  ): AsyncIterable<Receipt<'sinch'>>;
  /** Verifies the key, the project, the app and its region by reading the app. */
  verify(options?: TransportOptions): Promise<void>;
}
