/**
 * The signed feed (model-feed plan, "How it works"): what a daemon reads every hour to learn the model ids each
 * provider is seen to serve and, later, each harness's newest release. It is DATA ONLY and says nothing about a
 * default, a tier or an effort, so a compromised feed can add rows a person has not reviewed and nothing else.
 *
 * ONE OWNER FOR THE FACTS. The grammar, the caps, the lifetime, the compiled keys and the signed bytes live in
 * `./rules.ts`, which imports no package, so the signing job and every daemon agree by construction. This file is the
 * daemon's zod schema over them.
 */
import { hours, InstantSchema } from '@ferretry/std';
import { z } from 'zod';
import { FEED_MAX_MODEL_IDS, MODEL_ID_PATTERN, PROVIDER_PATTERN, TARGET_PATTERN, VERSION_PATTERN } from './rules.ts';

export * from './rules.ts';

/** How often a daemon reads it (plus once at boot, and whenever a person presses Refresh). */
export const FEED_READ_EVERY = hours(1);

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
