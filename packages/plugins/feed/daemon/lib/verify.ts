/**
 * Checking a feed: who signed it, whether it is a feed, and whether it is one this machine may take now. Pure over a
 * crypto port, so a test injects its own key and the product compiles none in.
 *
 * Order matters: the signature is checked over the RAW document before any schema is applied, so nothing a schema
 * would fill in or reshape can change what was signed.
 */
import { type Result, err, ok } from '@ferretry/std';
import { fromBase64Url, toBase64Url, type CloneCrypto } from '@ferretry/std/sealing';
import {
  type Feed,
  FEED_CLOCK_SLACK_MS,
  FEED_LIFETIME_MS,
  FeedSchema,
  type SignedFeed,
  SignedFeedSchema,
  feedSignedBytes,
} from '../../contract/index.ts';

/** The two things this plugin needs of the platform's crypto. */
export type FeedCrypto = Pick<CloneCrypto, 'sha256' | 'verifyEd25519'>;

/** The envelope a body spells, or why it is not one. */
export function parseEnvelope(text: string): Result<SignedFeed, string> {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return err('it is not a signed feed');
  }
  const parsed = SignedFeedSchema.safeParse(raw);
  return parsed.success ? ok(parsed.data) : err('it is not a signed feed');
}

/** Every usable compiled key by its id. An empty or malformed slot is skipped: it verifies nothing. */
async function trusted(crypto: FeedCrypto, slots: readonly string[]): Promise<ReadonlyMap<string, Uint8Array>> {
  const keys = new Map<string, Uint8Array>();
  for (const slot of slots) {
    const spki = slot === '' ? null : fromBase64Url(slot);
    if (spki !== null) keys.set(toBase64Url(await crypto.sha256(spki)), spki);
  }
  return keys;
}

/** Whether this build trusts any feed key at all: with none, no read can ever be accepted. */
export async function hasFeedKey(crypto: FeedCrypto, slots: readonly string[]): Promise<boolean> {
  return (await trusted(crypto, slots)).size > 0;
}

/** The feed an envelope carries, once a compiled key has signed exactly that document. */
export async function verifyEnvelope(
  crypto: FeedCrypto,
  slots: readonly string[],
  envelope: SignedFeed,
): Promise<Result<Feed, string>> {
  const keys = await trusted(crypto, slots);
  if (keys.size === 0) return err('no feed key compiled in');
  const key = keys.get(envelope.keyId);
  if (key === undefined) return err('it is signed by a key this build does not trust');
  const signed = feedSignedBytes(envelope.feed);
  const signature = fromBase64Url(envelope.signature);
  if (!signed.ok) return err(`it has no single spelling to sign (${signed.error})`);
  if (signature === null || !(await crypto.verifyEd25519(key, signature, signed.value)))
    return err('its signature does not verify');
  const feed = FeedSchema.safeParse(envelope.feed);
  return feed.success ? ok(feed.data) : err('it is signed but is not a feed this build understands');
}

/** What a verified feed is to this machine, given the sequence it holds and the time. */
export type Judgement =
  | { readonly kind: 'take' }
  | { readonly kind: 'same' }
  | { readonly kind: 'refuse'; readonly reason: string };

/** Sequence must rise, the feed must not be past its expiry, and it may not claim more than the lifetime. */
export function judgeFeed(feed: Feed, heldSequence: number | undefined, nowMs: number): Judgement {
  const expires = Date.parse(feed.expires);
  if (expires <= nowMs) return { kind: 'refuse', reason: `it expired on ${feed.expires}` };
  if (expires > nowMs + FEED_LIFETIME_MS + FEED_CLOCK_SLACK_MS)
    return { kind: 'refuse', reason: 'it claims to last longer than 7 days' };
  if (heldSequence !== undefined && feed.sequence < heldSequence)
    return {
      kind: 'refuse',
      reason: `it is older than the one held (sequence ${String(feed.sequence)}, held ${String(heldSequence)})`,
    };
  return heldSequence === feed.sequence ? { kind: 'same' } : { kind: 'take' };
}
