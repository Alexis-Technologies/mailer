// Not ported: the types of ./attachments, attachments read from a path, a URL,
// a data URI or a stream (after nodemailer and sently).

import type { Attachment, IdGenerator } from '../../index.js';

/**
 * The fields of the attachment a helper makes, each with a default the helper
 * finds: the file name of the path or URL, and the type of its extension or
 * the one the server or data URI gives.
 */
export interface AttachmentOptions {
  /** The file name the recipient sees. */
  readonly filename?: string;
  /** The media type, such as `application/pdf`. */
  readonly contentType?: `${string}/${string}`;
  /**
   * The Content-ID the HTML refers to as `cid:`, needed for an inline
   * attachment.
   */
  readonly contentId?: string;
  /**
   * Whether the attachment is shown in the HTML rather than listed.
   * @default false
   */
  readonly inline?: boolean;
}

/** Options of {@link fromPath}. */
export interface FromPathOptions extends AttachmentOptions {
  /**
   * A directory the file must be in, once both are resolved with `realpath`,
   * so that neither `..` nor a symbolic link leads out of it.  Pass it when
   * the path comes from a user.
   */
  readonly root?: string;
  /**
   * The longest file taken, in bytes, when it is made and each time it is
   * read.
   * @default 26214400
   */
  readonly maxBytes?: number;
}

/** Options of {@link fromUrl}. */
export interface FromUrlOptions extends AttachmentOptions {
  /**
   * The `fetch` to use, such as one through a proxy. Without it, and
   * without `allowUrl`, the request goes over `node:http`/`node:https` on a
   * socket of its own whose lookup refuses every address that is not public,
   * so the address checked is the one connected to (no DNS rebinding); with
   * it, every address the name resolves to is checked before the request.
   */
  readonly fetch?: typeof globalThis.fetch;
  /** Request header fields, sent to the origin of the URL only. */
  readonly headers?: Readonly<Record<string, string>>;
  /** Cancels the request. */
  readonly signal?: AbortSignal;
  /**
   * The time the request and its body may take, in milliseconds; 0 or
   * `Infinity` for none.
   * @default 30000
   */
  readonly timeout?: number;
  /**
   * The most bytes the body may have.
   * @default 26214400
   */
  readonly maxBytes?: number;
  /**
   * The most redirects to follow, each checked by `allowUrl`.
   * @default 5
   */
  readonly maxRedirects?: number;
  /**
   * Whether to fetch a URL, the first and each one a redirect leads to.  By
   * default, {@link isPublicUrl} of the host as written, then every address
   * its name resolves to through `lookup`: `localhost` and the loopback,
   * private, link-local and other ranges it lists are refused, and in IPv6
   * all but the global unicast space.  Without a `fetch` the addresses are
   * checked by the socket that connects, so a name that answers otherwise the
   * second time (DNS rebinding) is refused too.  It replaces the check of the
   * addresses, which the request then leaves to the global `fetch`.  A
   * redirect from https to http is refused whatever this says.
   */
  readonly allowUrl?: (url: URL) => boolean | Promise<boolean>;
  /**
   * Resolves a host name for the default check, as `dns.promises.lookup`
   * with `{ all: true, verbatim: true }` does.  Not called when `allowUrl` is
   * given.
   */
  readonly lookup?: (
    hostname: string,
    options: { readonly all: true; readonly verbatim: true },
  ) => Promise<readonly { readonly address: string; readonly family: number }[]>;
}

/** Options of {@link fromDataUri}. */
export interface FromDataUriOptions extends AttachmentOptions {
  /**
   * The most bytes the data URI may hold.
   * @default 26214400
   */
  readonly maxBytes?: number;
}

/** Options of {@link fromStream}. */
export interface FromStreamOptions extends AttachmentOptions {
  /**
   * The most bytes the stream may give.
   * @default 26214400
   */
  readonly maxBytes?: number;
  /** Stops reading. */
  readonly signal?: AbortSignal;
}

/** Options of {@link inlineDataUrls}. */
export interface InlineDataUrlsOptions {
  /**
   * The most bytes one image may hold.
   * @default 26214400
   */
  readonly maxBytes?: number;
  /**
   * The longest HTML taken, in characters: a longer one is refused with a
   * `MailerRangeError` (`ALX_ERR_LIMIT_EXCEEDED`) before it is read.
   * @default 67108864
   */
  readonly maxLength?: number;
  /** Makes the left half of each Content-ID instead of a UUID. */
  readonly generateId?: IdGenerator;
  /**
   * The right half of each Content-ID.
   * @default "localhost"
   */
  readonly domain?: string;
}

/**
 * Makes an attachment of a file, read again each time the message is read.
 * Each reading opens the file that was checked: one that a link or a renamed
 * directory has put in its place since, or that has grown past `maxBytes`,
 * fails the reading.
 *
 * @example
 * ```js
 * const { fromPath } = require('@alexify/mailer/attachments');
 * const report = await fromPath('./reports/october.pdf');
 * ```
 * @throws {MailerTypeError} `ALX_ERR_INVALID_ARGUMENT` If the path is not that of a file;
 * `ALX_ERR_INVALID_MESSAGE` if a field of the attachment is invalid; `ALX_ERR_INVALID_CONFIG`
 * if an option is.
 * @throws {MailerRangeError} `ALX_ERR_NOT_ALLOWED` If the file is outside `root`, or a reading
 * finds another file in its place; `ALX_ERR_LIMIT_EXCEEDED` if it holds more than `maxBytes`.
 */
export declare function fromPath(path: string, options?: FromPathOptions): Promise<Attachment>;

/**
 * Makes an attachment of what an http or https URL answers, fetched now and
 * held in memory.
 *
 * @throws {MailerTypeError} `ALX_ERR_INVALID_ARGUMENT` If the URL does not parse;
 * `ALX_ERR_NOT_ALLOWED` if it is not http or https;
 * `ALX_ERR_INVALID_MESSAGE` if a field of the attachment is invalid; `ALX_ERR_INVALID_CONFIG`
 * if an option is.
 * @throws {MailerRangeError} `ALX_ERR_NOT_ALLOWED` If the URL, or one it redirects to, is not
 * allowed, or a redirect downgrades https to http; `ALX_ERR_LIMIT_EXCEEDED` if the body holds
 * more than `maxBytes`, or the URL redirects more than `maxRedirects` times.
 */
export declare function fromUrl(url: string | URL, options?: FromUrlOptions): Promise<Attachment>;

/**
 * Makes an attachment of a `data:` URI (RFC 2397), base64 or
 * percent-encoded.
 *
 * @throws {MailerTypeError} `ALX_ERR_INVALID_ARGUMENT` If it is no data URI;
 * `ALX_ERR_INVALID_MESSAGE` if a field of the attachment is invalid; `ALX_ERR_INVALID_CONFIG`
 * if an option is.
 * @throws {MailerRangeError} `ALX_ERR_LIMIT_EXCEEDED` If it holds more than `maxBytes`.
 */
export declare function fromDataUri(uri: string, options?: FromDataUriOptions): Attachment;

/**
 * Makes an attachment of what a stream gives, read now and held in memory,
 * since a message may be read more than once and a stream cannot be.
 *
 * @throws {MailerTypeError} `ALX_ERR_INVALID_ARGUMENT` If the source is no async iterable of
 * bytes;
 * `ALX_ERR_INVALID_MESSAGE` if a field of the attachment is invalid; `ALX_ERR_INVALID_CONFIG`
 * if an option is.
 * @throws {MailerRangeError} `ALX_ERR_LIMIT_EXCEEDED` If it gives more than `maxBytes`.
 */
export declare function fromStream(
  source: AsyncIterable<Uint8Array> | ReadableStream<Uint8Array>,
  options?: FromStreamOptions,
): Promise<Attachment>;

/**
 * Turns the images of HTML given as data URIs into inline attachments, each
 * referred to by its Content-ID.
 *
 * @example
 * ```js
 * const { html, attachments } = inlineDataUrls('<img src="data:image/png;base64,iVBOR…">');
 * createMessage({ ...fields, content: { html }, attachments });
 * ```
 * @throws {MailerTypeError} `ALX_ERR_INVALID_ARGUMENT` If `html` is not a string, or the data
 * URI of an image does not parse; `ALX_ERR_INVALID_CONFIG` if an option is invalid.
 * @throws {MailerRangeError} `ALX_ERR_LIMIT_EXCEEDED` If the HTML is longer than `maxLength`, or
 * an image holds more than `maxBytes`.
 */
export declare function inlineDataUrls(
  html: string,
  options?: InlineDataUrlsOptions,
): { readonly html: string; readonly attachments: readonly Attachment[] };

/**
 * The check of a URL {@link fromUrl} makes when no `allowUrl` is given.  It
 * reads the host of the URL as written: no `localhost`, and no IP literal in a
 * loopback, private, link-local, multicast, reserved or documentation range,
 * or in an IPv6 range that carries an IPv4 address (IPv4-compatible, NAT64,
 * 6to4), and in IPv6 none outside the global unicast space.  A host name is not
 * resolved here: `fromUrl` checks what it resolves to where its socket connects.
 */
export declare function isPublicUrl(url: URL): boolean;
