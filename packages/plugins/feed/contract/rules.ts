/**
 * The feed's FACTS that two programs must agree on, in one file with NO package dependency: the signing job runs under
 * plain `node` in a CI job that installs nothing (docs/model-catalog.md § The signed model feed), so what it checks and what it signs must be
 * importable by relative path alone. The daemon's schema (`./feed.ts`, zod) is built from these same constants, so the
 * signer's re-check and the daemon's verifier cannot drift apart.
 *
 * The one relative import below is RFC 8785 itself: `canonicalJson` is the repository's single spelling of a signed
 * document, and `packages/std/src/canonical-json.ts` imports nothing.
 */
import { canonicalJson } from '../../../std/src/canonical-json.ts';

/** Where the feed is read from: the `ferretry-feed` Pages project's own origin (a service address, never a user's). */
export const FEED_ORIGIN = 'https://ferretry-feed.pages.dev';
/** The one file read at that origin. */
export const FEED_FILE = 'feed.json';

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
 * EMPTY UNTIL `scripts/local/bootstrap-model-feed.sh` HAS RUN (no owner step), which opens the one-line PR that puts the printed
 * public half in `current`. Keep each slot on its own line: that PR rewrites exactly one. An empty slot verifies nothing:
 * with both empty a daemon says "model feed not set up on this build: no key compiled in" and keeps the curated lists,
 * and it never accepts an unsigned feed.
 */
export const FEED_KEYS: { readonly current: string; readonly next: string } = {
  current: 'MCowBQYDK2VwAyEAiO8D69uFFf1eTuMzWghKc3zGuSbcNYeKsahnNLmVy6A',
  next: '',
};

export const PROVIDER_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/u;
export const MODEL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/@+[\]-]{0,127}$/u;
export const TARGET_PATTERN = /^[a-z0-9][a-z0-9_-]{0,31}$/u;
export const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]{1,32})?$/u;

/** The exact bytes a feed signature covers, or why the document has no single spelling. */
export function feedSignedBytes(
  feed: unknown,
): { readonly ok: true; readonly value: Uint8Array } | { readonly ok: false; readonly error: string } {
  const spelled = canonicalJson(feed);
  return spelled.ok
    ? { ok: true, value: new TextEncoder().encode(`${FEED_SIGNATURE_CONTEXT}${spelled.text}`) }
    : { ok: false, error: spelled.reason };
}
