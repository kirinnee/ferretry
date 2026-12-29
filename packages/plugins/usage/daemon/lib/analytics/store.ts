import { createHash } from 'node:crypto';
import { ANALYTICS_PRICING_RATE_SLOTS, type AnalyticsRawSession } from '../../../contract/index.ts';
import type { CommandCostStore } from './command-costs.ts';
import type { AnalyticsPriceGap, AnalyticsPricingRate, AnalyticsUsagePricingSnapshot } from './pricing.ts';
import type { AnalyticsUsageRefusal } from './turn-fold.ts';

/**
 * The stored analytics schema this daemon materializes.
 *
 * Version 1 was a derivation held in memory for the length of one request; 2 was the first durable
 * table of ingested rows carrying an ingest-time price. A client that reads the version can therefore
 * tell a daemon whose costs were computed when the row was written from one that computed them when
 * the query ran, which are different numbers the moment an operator edits the rate catalog.
 *
 * It is `3` because the row grew columns: a reasoning-token measure, the rate that prices it, and the
 * currency, unit, provenance and last-sync instant a stored price is now explained by. NO MIGRATION
 * IS WRITTEN FOR IT, deliberately — this index is disposable by contract, every row is derivable from
 * the session's own durable documents, and `decideAnalyticsIndexSchema` already drops an index whose
 * version it does not recognise and rebuilds it. A migration here would be a second, hand-maintained
 * definition of a shape that one re-ingestion pass reproduces exactly.
 *
 * It is `4` because the row gained ACTIVE time (`active_duration_ms`), folded from transcript record timestamps.
 * Every stored row must be re-folded to answer it, which is exactly what the version-driven drop-and-rebuild does; the
 * version is also in every ingest signature, so no stale row survives.
 *
 * The ferret's PURPOSE (`purpose`, read from its start options) did NOT move the version: it is a nullable column, so
 * an existing index gains it in place and keeps its rows, which read as Unlabelled. A ferret that named no purpose signs
 * exactly as it did before the column, so nothing already stored is read again.
 *
 * It is `5` because `inputTokens` changed MEANING, not shape: it is the uncached input only, with the cache counts
 * beside it (`TurnUsage`), and `tokens` adds every part. A row stored at 4 holds the old figures, and a session whose
 * cache outweighed its input was dropped outright; the version-driven rebuild folds every session again.
 */
export const ANALYTICS_INDEX_SCHEMA_VERSION = 5;

/**
 * The one older version an index is UPGRADED from rather than dropped. Schema 4 has the same columns as 5; only the
 * meaning of `input_tokens` moved, and a row is evidence of what a session cost, so it is carried (see
 * {@link CARRIED_SIGNATURE_PREFIX}) until its transcript has been folded again.
 */
export const ANALYTICS_UPGRADABLE_FROM_VERSION = 4;

/**
 * What a row carried over from schema 4 has in front of its old signature. It can never equal a signature this build
 * computes (those are bare hex), so the row is always due a re-fold, and the ingestion pass knows that a refused re-fold
 * must NOT replace it: the carried figures are the only evidence left of what that session spent.
 */
export const CARRIED_SIGNATURE_PREFIX = 'carried-from-4:';

/**
 * THE COUNTING RULES a row was built under. A row's signature starts with {@link CURRENT_RULES_PREFIX}; a row without it was
 * counted the OLD way (the per-request turn reader of builds before 2026-12-23: every line of a Claude request added, no
 * cache-write split, a transcript cut at 8 MiB). It is read again, newest first, and until it is it is shown as "not counted
 * again yet", never as a right number. Nothing is stored beside the signature: a stamp in a value that already exists is not a
 * shape change, so no table, column or schema version moves and no row is dropped.
 *
 * WHOEVER CORRECTS THE COUNTING RAISES THIS NUMBER. A proven row of the current rules is never replaced by a read that finds fewer
 * tokens (a ferret's spend never falls); only a new version lets a row counted too high shrink. Without it a row counted wrongly
 * under this version stands for ever.
 */
const INDEX_ROWS_RULES_VERSION = 2;

/** What a signature built under the current rules starts with. */
const CURRENT_RULES_PREFIX = `r${String(INDEX_ROWS_RULES_VERSION)}:`;

/**
 * The second stamp: a row built under the current rules whose figures are a FLOOR (a read to its end with a cache write that has no
 * split by lifetime, a record that could not be read, an earlier conversation not counted). Its tokens and its known dollars are
 * stored as they are and the row says "at least". It is the same free-text signature, so no shape moves.
 */
const FLOOR_RULES_PREFIX = `r${String(INDEX_ROWS_RULES_VERSION)}f:`;

/**
 * The third stamp: a floor whose TOKENS are all there, so only their price is in doubt (a cache write with no split by lifetime). What the
 * session can have cost at most is then known. A floor with the second stamp alone says nothing about its tokens: some may be missing. It
 * STARTS with the second stamp, so a build from before it still reads such a row as a floor of the current rules.
 */
const WHOLE_TOKENS_FLOOR_PREFIX = `${FLOOR_RULES_PREFIX}w:`;
/** The longer one first: it starts with the other. */
const FLOOR_PREFIXES = [WHOLE_TOKENS_FLOOR_PREFIX, FLOOR_RULES_PREFIX] as const;

/** Whether a stored signature was built under the current counting rules (a bare hash and a carried one were not). */
export function isCurrentRulesSignature(signature: string): boolean {
  return signature.startsWith(CURRENT_RULES_PREFIX) || isFloorSignature(signature);
}

/** Whether a stored row's figures are a floor ("at least"). */
export function isFloorSignature(signature: string): boolean {
  return signature.startsWith(FLOOR_RULES_PREFIX);
}

/** Whether a floor row may lack tokens, not only the price of some. */
export function lacksTokensSignature(signature: string): boolean {
  return isFloorSignature(signature) && !signature.startsWith(WHOLE_TOKENS_FLOOR_PREFIX);
}

/** The signature of a row whose figures are a floor: the pass's own signature with the second stamp, or the third when every token is there. */
export function floorSignature(signature: string, wholeTokens = false): string {
  return signature.startsWith(CURRENT_RULES_PREFIX)
    ? `${wholeTokens ? WHOLE_TOKENS_FLOOR_PREFIX : FLOOR_RULES_PREFIX}${signature.slice(CURRENT_RULES_PREFIX.length)}`
    : signature;
}

/** Whether two signatures name the same pass: a floor row stands for the same inputs as its unstamped signature. */
export function sameSignature(a: string | undefined, b: string): boolean {
  if (a === undefined) return false;
  const plain = (signature: string): string => {
    const stamp = FLOOR_PREFIXES.find(prefix => signature.startsWith(prefix));
    return stamp === undefined ? signature : `${CURRENT_RULES_PREFIX}${signature.slice(stamp.length)}`;
  };
  return plain(a) === plain(b);
}

/**
 * One session as the analytics index holds it.
 *
 * `usageRefusal` and the token columns in `raw` are TWO HALVES OF ONE FACT and the store keeps them
 * consistent: a refusal means every token column is `null` and the cost is unpriced, and a proven
 * total means the refusal is `null`. Storing the reason rather than only the absence is what lets the
 * daemon answer "this session's transcript could not be found" instead of the flatly wrong "this
 * session used no tokens" — and it is what lets a later pass tell a refusal worth re-attempting from
 * a total that is already final.
 */
export interface AnalyticsStoredSession {
  /** The wire row, priced when it was ingested. */
  readonly raw: AnalyticsRawSession;
  /** The instant the session ended, as the durable state document recorded it. */
  readonly finishedAt: string;
  /** Why this session has no token total, or `null` when it has one. */
  readonly usageRefusal: AnalyticsUsageRefusal | null;
  /** The rate that produced `raw.equivalentApiCostUsdMicros`, or why none did. */
  readonly pricing: AnalyticsUsagePricingSnapshot | null;
  /** The evidence fingerprint this row was built from; see `analyticsIngestSignature`. */
  readonly signature: string;
  /** When this daemon wrote the row. */
  readonly ingestedAt: string;
}

/** What the stored index consists of, as the store itself can count it. */
export interface AnalyticsStoreStatus {
  readonly schemaVersion: number;
  readonly sessions: number;
  /** Rows carrying a proven token total. */
  readonly tokenSessions: number;
  /** Rows whose transcript evidence this daemon refused; never counted as zero-token sessions. */
  readonly refusedUsageSessions: number;
  /** The newest `ingestedAt` in the table, or `null` when nothing is ingested. */
  readonly lastIngestedAt: string | null;
}

/**
 * The durable analytics materialization, behind an interface.
 *
 * DISPOSABLE BY CONTRACT. Nothing here is a source of truth: every row is derived from a session's own
 * durable documents and its own transcript, and `drop` exists so the whole table can be discarded and
 * rebuilt from those records. A store that could not be dropped would be a second authority on what
 * the fleet did, which is the one thing an index must never become.
 *
 * IDEMPOTENT BY KEY. `upsert` is keyed on the session id, so a pass that runs twice — a retry after a
 * crash, two overlapping sweeps — replaces a row rather than adding to it. There is no accumulating
 * column anywhere in the schema, so re-ingestion cannot double-count by construction rather than by
 * the caller remembering not to.
 */
export interface AnalyticsIndexStore {
  /** The evidence fingerprint and usage outcome already stored per session id. */
  ingested(): ReadonlyMap<string, AnalyticsIngestedMarker>;
  /** Write or replace rows. Keyed on session id; never additive. */
  upsert(rows: readonly AnalyticsStoredSession[]): void;
  /** Drop rows for sessions the daemon no longer holds a durable record for. */
  forget(ids: readonly string[]): void;
  /** Every stored row, for the query surface to filter and aggregate. */
  rows(): readonly AnalyticsStoredSession[];
  /** One stored row by its session id: a keyed read, never a scan. `undefined` when the id holds no row. */
  row(id: string): AnalyticsStoredSession | undefined;
  status(): AnalyticsStoreStatus;
  /** Discard the whole materialization. The next pass rebuilds it from the durable records. */
  drop(): void;
}

/** What opening the analytics store produced, and whether anything survived the open. */
export interface OpenedAnalyticsIndexStore {
  readonly store: AnalyticsIndexStore;
  /**
   * What each session's commands cost, kept in the same file and removed with the session by `store` itself (forget, drop, a
   * session that ended again). Additive: the index version did not move for it.
   */
  readonly commands: CommandCostStore;
  /**
   * `true` when the file was created fresh or thrown away on open, so the daemon owes a full pass
   * rather than an incremental one. Reported rather than inferred from an empty table: an index that
   * genuinely holds no finished sessions is not the same as one that was just discarded.
   */
  readonly rebuildRequired: boolean;
}

/** What the store remembers about a session it has already ingested. */
export interface AnalyticsIngestedMarker {
  readonly signature: string;
  /** `true` when the stored row carries a proven token total, so its transcript need not be read again. */
  readonly hasUsage: boolean;
  /** The stored row's token total and end time: a read that finds FEWER tokens at the same end time does not replace a proven row. */
  readonly tokens?: number | null;
  readonly finishedAt?: string;
  /** The stored row's dollars (micros): a read that finds the model off the price list does not take them away. */
  readonly dollars?: number | null;
  /** The model a row with tokens has no price for, and why: an archived row is counted again once the price list has one. */
  readonly noPrice?: AnalyticsPriceGap;
}

/** Opening an existing analytics index: keep it, or throw it away and rebuild. */
export type AnalyticsIndexSchemaDecision = 'create' | 'use' | 'drop-and-rebuild';

/** The state of an analytics index file as an adapter finds it on disk. */
export interface AnalyticsIndexShape {
  readonly foundVersion: number;
  readonly hasTables: boolean;
  readonly hasExpectedShape: boolean;
}

/**
 * Whether an analytics index found on disk may be served.
 *
 * FAIL CLOSED ON AMBIGUOUS EVIDENCE. An unrecognised version, a shape that does not match, or a file
 * is DROPPED rather than read as far as it
 * parses. Dropping costs one re-ingestion pass; serving it reports another daemon's spend, or this
 * daemon's spend under a derivation nobody can name, as fact.
 */
export function decideAnalyticsIndexSchema(shape: AnalyticsIndexShape): AnalyticsIndexSchemaDecision {
  if (!shape.hasTables) return 'create';
  return shape.foundVersion === ANALYTICS_INDEX_SCHEMA_VERSION && shape.hasExpectedShape ? 'use' : 'drop-and-rebuild';
}

/**
 * A hash over a list of values whose encoding is unambiguous by construction.
 *
 * Each part is serialized as a JSON token — strings quoted and escaped, numbers and booleans bare,
 * null for an absent one — so no value's CONTENT can be read as structure. That matters because a
 * catalog or session field can hold bytes a hand-rolled separator would treat as a boundary:
 * `NonEmptyStringSchema` trims whitespace but admits control characters, so a NUL inside a model id used
 * to hash the same as a value split across two fields, and an alias containing a comma hashed the same as
 * two aliases. JSON escapes both to literals, so two different lists can never encode the same bytes, and
 * an absent value (null) stays distinct from an empty string ("").
 */
function fingerprint(parts: readonly (string | number | boolean | null | undefined)[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

/**
 * A fingerprint of the operator's rate catalog.
 *
 * It is part of every session's signature, so editing the catalog re-prices the index on the next pass
 * instead of leaving rows priced by rates the operator has withdrawn. That is not the same as history
 * mutating silently: each stored row carries the rate snapshot it was priced with, and a correctly
 * authored catalog change is bounded by `validFrom`/`validThrough`, so re-pricing a past session
 * resolves the same rate it resolved before.
 *
 * Order-insensitive, because a catalog that lists the same rates in a different order is the same
 * catalog and must not force the whole fleet to be re-ingested.
 */
export function analyticsPricingCatalogFingerprint(catalog: readonly AnalyticsPricingRate[]): string {
  const entries = catalog
    .map(rate =>
      fingerprint([
        rate.pricingKey,
        rate.modelId,
        // Each alias is its own encoded part, not a comma-joined blob: ['a,b','c'] and ['a','b,c']
        // are different alias sets that a comma join hashed identically.
        ...[...rate.aliases].sort(),
        rate.provider,
        rate.currency,
        // Every slot, read through the protocol's own list: a rate the catalog grows must change the
        // fingerprint, and a hand-written field list is exactly how one would silently stop doing so.
        ...ANALYTICS_PRICING_RATE_SLOTS.map(slot => rate.rates[slot]),
        rate.source.kind,
        rate.source.kind === 'manual' ? null : rate.source.sourceUrl,
        rate.source.kind === 'model_catalog' ? rate.source.catalog : null,
        rate.source.kind === 'model_catalog' && rate.source.conflict === true ? 'conflict' : null,
        rate.verifiedAt,
        rate.validFrom,
        rate.validThrough,
        rate.lastSyncedAt,
      ]),
    )
    .sort();
  return fingerprint([ANALYTICS_INDEX_SCHEMA_VERSION, ...entries]);
}

/** The session facts a stored row is derived from, for signing. */
export interface AnalyticsSignedEvidence {
  readonly id: string;
  readonly createdAt: string;
  readonly finishedAt: string;
  readonly status: string;
  readonly agent?: string | null;
  readonly selectedModel?: string | null;
  readonly contextWindow?: number | null;
  readonly harness?: string | null;
  readonly mode?: string | null;
  readonly label?: string | null;
  readonly cwd?: string | null;
  readonly parent?: string | null;
  readonly purpose?: string | null;
  readonly startedAt?: string | null;
  readonly turns?: number | null;
  readonly contextEndPercent?: number | null;
}

/**
 * A cheap fingerprint of everything outside the transcript that decides a row.
 *
 * WHAT IT BUYS. A session that has already been ingested and whose signature has not changed does not
 * have its transcript read again. Before the store existed, every analytics query folded every
 * finished session's whole transcript, so the cost of one question grew with the whole history of the
 * fleet. The signature is what turns that into a one-time cost per session.
 *
 * WHY THE TRANSCRIPT IS NOT IN IT. Fingerprinting the transcript would mean reading the transcript,
 * which is the exact work the signature exists to avoid. It is sound to leave out because a session
 * only reaches here with a durable terminal state, and a finished session's transcript is final — but
 * that soundness is why a REFUSED fold is re-attempted on later passes anyway: a refusal is a
 * statement about what this daemon could read, not proof about what the session spent.
 */
export function analyticsIngestSignature(evidence: AnalyticsSignedEvidence, pricingFingerprint: string): string {
  return `${CURRENT_RULES_PREFIX}${fingerprint([
    ANALYTICS_INDEX_SCHEMA_VERSION,
    pricingFingerprint,
    evidence.id,
    evidence.createdAt,
    evidence.finishedAt,
    evidence.status,
    evidence.agent,
    evidence.selectedModel,
    evidence.contextWindow,
    evidence.harness,
    evidence.mode,
    evidence.label,
    evidence.cwd,
    evidence.parent,
    evidence.startedAt,
    evidence.turns,
    evidence.contextEndPercent,
    // Only a NAMED purpose is signed, so a row stored before the field existed keeps its signature.
    ...(evidence.purpose == null ? [] : [evidence.purpose]),
  ])}`;
}
