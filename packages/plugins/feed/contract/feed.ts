/**
 * The signed feed (model-feed plan, "How it works"): what a daemon reads every hour to learn the model ids each
 * provider is seen to serve and, later, each harness's newest release. It is DATA ONLY and says nothing about a
 * default, a tier or an effort, so a compromised feed can add rows a person has not reviewed and nothing else.
 *
 * ONE OWNER FOR THE BYTES THAT ARE SIGNED. {@link feedSignedBytes} is what the signing job and every daemon both call,
 * so the two can never disagree about what a signature covers.
 */
import { canonicalJson, hours, InstantSchema, type Result, err, ok } from '@ferretry/std';
import { utf8Bytes } from '@ferretry/std/sealing';
import { z } from 'zod';

/** Where the feed is read from: the `ferretry-feed` Pages project's own origin (a service address, never a user's). */
export const FEED_ORIGIN = 'https://ferretry-feed.pages.dev';
/** The one file read at that origin. */
export const FEED_FILE = 'feed.json';
/** How often a daemon reads it (plus once at boot, and whenever a person presses Refresh). */
export const FEED_READ_EVERY = hours(1);
/** A feed lives this long, then it is shown as old; a feed claiming longer is refused. */
export const FEED_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
/** Clock slack allowed on the lifetime check. */
export const FEED_CLOCK_SLACK_MS = 60 * 60 * 1000;
/** The most bytes one read takes. */
export const FEED_MAX_BYTES = 2 * 1024 * 1024;
/** The most model ids one feed holds across every provider (the catalog's own cap). */
export const FEED_MAX_MODEL_IDS = 2000;

/**
 * What a feed signature covers: this line, then the canonical (RFC 8785) JSON of the feed. The prefix is domain
 * separation, so a signature made for some other document can never stand in for a feed.
 */
export const FEED_SIGNATURE_CONTEXT = 'ferretry-model-feed-v1\n';

/**
 * The Ed25519 public keys a build trusts for the feed, as base64url SPKI DER: the key in use and the next one, so a
 * rotation ships before the old key is retired.
 *
 * EMPTY UNTIL THE OWNER SETS UP FEED SIGNING (slice 2). An empty slot verifies nothing: with both empty a read fails
 * closed with the sentence "no feed key compiled in", and the list this machine already holds stays in effect.
 */
export const FEED_KEYS: { readonly current: string; readonly next: string } = { current: '', next: '' };

const PROVIDER_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/u;
const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@+[\]-]{0,127}$/u;
const TARGET_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/u;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,32})?$/u;

export const ProviderKeySchema = z.string().regex(PROVIDER_PATTERN);
export const ModelIdSchema = z.string().regex(MODEL_ID_PATTERN);

/** One harness release for one target: where, how big, and what hash. Read by a later slice; checked here. */
const HarnessReleaseSchema = z.strictObject({
  target: z.string().regex(TARGET_PATTERN),
  url: z
    .url()
    .max(512)
    .refine(value => value.startsWith('https://'), 'a release is fetched over https'),
  bytes: z
    .number()
    .int()
    .positive()
    .max(2 ** 31),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
});
const HarnessEntrySchema = z.strictObject({
  version: z.string().regex(VERSION_PATTERN),
  soakedSince: InstantSchema,
  releases: z.array(HarnessReleaseSchema).min(1).max(16),
});

/**
 * The feed document. STRICT, and there is no field for a default model, a tier or an effort: a document that names one
 * is refused, not ignored (plan, "What a compromised feed could do").
 */
export const FeedSchema = z
  .strictObject({
    sequence: z.number().int().positive(),
    issuedAt: InstantSchema,
    expires: InstantSchema,
    models: z.record(ProviderKeySchema, z.array(ModelIdSchema).max(FEED_MAX_MODEL_IDS)),
    harnesses: z.record(ProviderKeySchema, HarnessEntrySchema).default({}),
  })
  .refine(
    feed => Object.values(feed.models).reduce((total, ids) => total + ids.length, 0) <= FEED_MAX_MODEL_IDS,
    `a feed names at most ${String(FEED_MAX_MODEL_IDS)} model ids`,
  );
export type Feed = z.infer<typeof FeedSchema>;

/**
 * What a feed arrives as. `feed` stays RAW here on purpose: the signature covers the document as its signer spelled it,
 * so it is checked before any default is filled in or any field is transformed.
 */
export const SignedFeedSchema = z.strictObject({
  /** base64url SHA-256 of the signing key's SPKI: which compiled slot to try, and a sentence for a key we do not know. */
  keyId: z.string().regex(/^[A-Za-z0-9_-]{43}$/u),
  /** base64url Ed25519 signature (64 bytes) over {@link feedSignedBytes}. */
  signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/u),
  feed: z.record(z.string(), z.unknown()),
});
export type SignedFeed = z.infer<typeof SignedFeedSchema>;

/** The exact bytes a feed signature covers, or why the document has no single spelling. */
export function feedSignedBytes(feed: unknown): Result<Uint8Array, string> {
  const spelled = canonicalJson(feed);
  return spelled.ok ? ok(utf8Bytes(`${FEED_SIGNATURE_CONTEXT}${spelled.text}`)) : err(spelled.reason);
}
