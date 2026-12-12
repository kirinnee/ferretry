/**
 * The model-feed SIGNER (model-feed plan, "Trust model"): re-checks the poller's unsigned feed against every rule, adds
 * the sequence and the dates, and signs the result with Ed25519 over RFC 8785 canonical JSON. It runs in the `sign` job
 * of `.github/workflows/model-feed.yaml`, the only job that holds the private key, which installs NOTHING: so this file
 * imports no package (only `node:` builtins and two relative files that import none), and runs under plain `node`
 * (22.18+, or 22.6+ with `--experimental-strip-types`) as well as `bun`.
 *
 *   printf '%s\n' "$KEY" | sign.ts --unsigned <poll output> --out-dir <dir> [--published <live feed.json>] [--now <iso>]
 *
 * THE KEY ARRIVES ON STDIN (PKCS#8 PEM), never an argument or the environment, and is never written, logged or echoed: no
 * message below carries any part of it. NOTHING THE POLLER WROTE IS TRUSTED: every rule is re-checked here, from the
 * SAME constants the daemon's verifier is built from (`contract/rules.ts`).
 *
 * It writes `<out-dir>/feed.json` and `<out-dir>/_headers` ONLY when the feed should be deployed, and prints
 * `deploy=true` or `deploy=false` on stdout for the workflow. It deploys when the content changed, and also when the
 * published feed is within {@link RENEW_WITHIN_MS} of its expiry (an unchanged list still has to be re-signed or every
 * daemon would call it old after a week).
 */
import { createHash, createPrivateKey, createPublicKey, type KeyObject, sign, verify } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonicalJson } from '../../../std/src/canonical-json.ts';
import {
  FEED_KEYS,
  FEED_LIFETIME_MS,
  FEED_MAX_BYTES,
  FEED_MAX_MODEL_IDS,
  MODEL_ID_PATTERN,
  PROVIDER_PATTERN,
  feedSignedBytes,
} from '../contract/rules.ts';

/** An unchanged feed is signed again when the live one has less than this left. */
export const RENEW_WITHIN_MS = 3 * 24 * 60 * 60 * 1000;
/** A sequence this large is not one we wrote; refusing it stops a hostile live file from ending the series. */
const MAX_PUBLISHED_SEQUENCE = 2 ** 31;

type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };
const ok = <T>(value: T): Result<T> => ({ ok: true, value });
const refuse = (error: string): { readonly ok: false; readonly error: string } => ({ ok: false, error });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export interface Content {
  readonly models: Readonly<Record<string, readonly string[]>>;
  readonly harnesses: Readonly<Record<string, never>>;
}

/**
 * The feed's CONTENT, checked: the poller's output and nothing else it might have added. Slice 2 carries models only, so
 * `harnesses` must be absent or empty (a harness release is checked by the slice that applies one).
 */
export function checkContent(unsigned: unknown): Result<Content> {
  if (!isRecord(unsigned)) return refuse('the poll output is not a document');
  for (const key of Object.keys(unsigned))
    if (key !== 'models' && key !== 'harnesses')
      return refuse(`the poll output has a field a feed does not (${key.slice(0, 40)})`);
  if (
    unsigned.harnesses !== undefined &&
    !(isRecord(unsigned.harnesses) && Object.keys(unsigned.harnesses).length === 0)
  )
    return refuse('the poll output names harness releases; this signer signs model lists only');
  const models = unsigned.models;
  if (!isRecord(models)) return refuse('the poll output has no model lists');
  let total = 0;
  const checked: Record<string, string[]> = {};
  for (const [provider, ids] of Object.entries(models)) {
    if (!PROVIDER_PATTERN.test(provider)) return refuse(`"${provider.slice(0, 40)}" is not a provider key`);
    if (!Array.isArray(ids) || ids.length === 0) return refuse(`${provider} has no list of model ids`);
    const seen = new Set<string>();
    for (const id of ids as unknown[]) {
      if (typeof id !== 'string' || !MODEL_ID_PATTERN.test(id))
        return refuse(`${provider} lists an id the grammar refuses`);
      if (seen.has(id)) return refuse(`${provider} lists ${id} twice`);
      seen.add(id);
    }
    total += ids.length;
    checked[provider] = ids as string[];
  }
  if (total === 0) return refuse('the poll output names no model ids at all');
  if (total > FEED_MAX_MODEL_IDS)
    return refuse(
      `the poll output names ${String(total)} model ids; a feed holds at most ${String(FEED_MAX_MODEL_IDS)}`,
    );
  return ok({ models: checked, harnesses: {} });
}

/** What the live feed says that the signer needs: its sequence, when it ends and what it held. */
export interface Published {
  readonly sequence: number;
  readonly expiresMs: number;
  readonly content: string;
}

const contentText = (content: { models: unknown; harnesses: unknown }): string => {
  const spelled = canonicalJson({ models: content.models, harnesses: content.harnesses ?? {} });
  return spelled.ok ? spelled.text : '';
};

/** Reads the live `feed.json` (an envelope), or says why it cannot be used as the sequence to go beyond. */
export function readPublished(text: string): Result<Published> {
  let envelope: unknown;
  try {
    envelope = JSON.parse(text);
  } catch {
    return refuse('the live feed is not JSON; refusing to guess its sequence');
  }
  const feed = isRecord(envelope) ? envelope.feed : undefined;
  if (!isRecord(feed)) return refuse('the live feed is not a signed feed; refusing to guess its sequence');
  const { sequence, expires } = feed;
  if (typeof sequence !== 'number' || !Number.isInteger(sequence) || sequence < 1 || sequence > MAX_PUBLISHED_SEQUENCE)
    return refuse('the live feed has no usable sequence; refusing to guess it');
  const expiresMs = typeof expires === 'string' ? Date.parse(expires) : Number.NaN;
  if (Number.isNaN(expiresMs)) return refuse('the live feed has no usable expiry; refusing to guess it');
  return ok({ sequence, expiresMs, content: contentText({ models: feed.models, harnesses: feed.harnesses }) });
}

export interface Built {
  readonly feed: Record<string, unknown>;
  /** Whether a deploy is due: the content changed, or the live feed is near its end. */
  readonly deploy: boolean;
  readonly why: string;
}

/**
 * The feed to sign: this run's content with a sequence ABOVE the live one's and an expiry of now + 7 days. With no live
 * feed (the first publish) the sequence starts at the epoch second, so a Pages outage that answers "not found" later can
 * still never put the series below what daemons hold.
 */
export function buildFeed(unsigned: unknown, published: Published | undefined, nowMs: number): Result<Built> {
  const content = checkContent(unsigned);
  if (!content.ok) return content;
  const sequence = published === undefined ? Math.max(1, Math.floor(nowMs / 1000)) : published.sequence + 1;
  if (published !== undefined && !(sequence > published.sequence)) return refuse('the sequence does not rise');
  const feed = {
    sequence,
    issuedAt: new Date(nowMs).toISOString(),
    expires: new Date(nowMs + FEED_LIFETIME_MS).toISOString(),
    models: content.value.models,
    harnesses: content.value.harnesses,
  };
  if (published === undefined) return ok({ feed, deploy: true, why: 'first publish' });
  if (contentText(content.value) !== published.content) return ok({ feed, deploy: true, why: 'the lists changed' });
  if (published.expiresMs - nowMs < RENEW_WITHIN_MS)
    return ok({ feed, deploy: true, why: 'the live feed is near its expiry; signing it again' });
  return ok({ feed, deploy: false, why: 'nothing changed' });
}

export interface Envelope {
  readonly keyId: string;
  readonly signature: string;
  readonly feed: Record<string, unknown>;
}

const base64Url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');

/** Signs `feed` with a PKCS#8 Ed25519 PEM and proves the signature with the key's own public half before answering. */
export function signFeed(
  feed: Record<string, unknown>,
  privateKeyPem: string,
  trusted: readonly string[] = [FEED_KEYS.current, FEED_KEYS.next],
): Result<Envelope> {
  let privateKey: KeyObject;
  try {
    privateKey = createPrivateKey(privateKeyPem);
  } catch {
    return refuse('no PKCS#8 signing key arrived on stdin');
  }
  if (privateKey.asymmetricKeyType !== 'ed25519') return refuse('the signing key is not an Ed25519 key');
  const publicKey = createPublicKey(privateKey);
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const keyId = base64Url(createHash('sha256').update(spki).digest());
  // Every daemon trusts the compiled keys and nothing else: a feed signed by another key would be refused by all of them.
  // With no key compiled in yet (the draft window before the key pull request merges) nothing can be checked, so the
  // first publish goes ahead; the moment either slot is set, a stored key that is neither FEED_KEYS.current nor .next
  // stops here, loudly, instead of shipping a feed no daemon accepts.
  const compiled = trusted.filter(slot => slot !== '');
  if (compiled.length > 0 && !compiled.includes(base64Url(spki)))
    return refuse(
      'the stored signing key is neither FEED_KEYS.current nor FEED_KEYS.next (contract/rules.ts); no daemon would accept a feed signed with it. Refusing to sign: merge the key pull request that compiles this key in, or store the key that is compiled in.',
    );
  const bytes = feedSignedBytes(feed);
  if (!bytes.ok) return refuse(`the feed has no single spelling to sign (${bytes.error})`);
  const signature = sign(null, Buffer.from(bytes.value), privateKey);
  if (!verify(null, Buffer.from(bytes.value), publicKey, signature)) return refuse('the signature did not verify');
  const envelope = { keyId, signature: base64Url(signature), feed };
  if (Buffer.byteLength(JSON.stringify(envelope)) > FEED_MAX_BYTES)
    return refuse('the signed feed is larger than a feed may be');
  return ok(envelope);
}

/** The headers Pages serves `feed.json` with: a daemon reads it hourly, so a few minutes of cache is plenty. */
const FEED_HEADERS = '/feed.json\n  Cache-Control: public, max-age=300\n  Access-Control-Allow-Origin: *\n';

function arg(argv: readonly string[], name: string): string | undefined {
  const at = argv.indexOf(name);
  return at === -1 ? undefined : argv[at + 1];
}

async function main(argv: readonly string[]): Promise<number> {
  const fail = (message: string): number => {
    process.stderr.write(`❌ ${message}\n`);
    return 1;
  };
  const unsignedFile = arg(argv, '--unsigned');
  const outDir = arg(argv, '--out-dir');
  const publishedFile = arg(argv, '--published');
  const now = arg(argv, '--now');
  if (unsignedFile === undefined || outDir === undefined) {
    process.stderr.write(
      'usage: sign.ts --unsigned <file> --out-dir <dir> [--published <file>] [--now <iso>]  (key on stdin)\n',
    );
    return 64;
  }
  const nowMs = now === undefined ? Date.now() : Date.parse(now);
  if (Number.isNaN(nowMs)) return fail('--now is not a time');
  // Everything that can refuse comes BEFORE the key is read.
  let unsigned: unknown;
  try {
    unsigned = JSON.parse(readFileSync(unsignedFile, 'utf8'));
  } catch {
    return fail('the poll output is not readable JSON');
  }
  let published: Published | undefined;
  if (publishedFile !== undefined && existsSync(publishedFile)) {
    const live = readPublished(readFileSync(publishedFile, 'utf8'));
    if (!live.ok) return fail(live.error);
    published = live.value;
  }
  const built = buildFeed(unsigned, published, nowMs);
  if (!built.ok) return fail(built.error);
  process.stderr.write(`ℹ️  ${built.value.why}\n`);
  if (!built.value.deploy) {
    process.stdout.write('deploy=false\n');
    return 0;
  }
  const signed = signFeed(built.value.feed, readFileSync(0, 'utf8'));
  if (!signed.ok) return fail(signed.error);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'feed.json'), `${JSON.stringify(signed.value)}\n`);
  writeFileSync(join(outDir, '_headers'), FEED_HEADERS);
  process.stderr.write(`✅ signed sequence ${String(built.value.feed.sequence)}\n`);
  process.stdout.write('deploy=true\n');
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2));
}
