import {
  type AnalyticsModelIdentity,
  type AnalyticsRawSession,
  normalizeAnalyticsModelIdentity,
} from '../../../contract/index.ts';
import {
  type AnalyticsPricingRate,
  type AnalyticsTokenUsage,
  type AnalyticsUsagePricingSnapshot,
  analyticsCatalogAliasGroups,
  snapshotAnalyticsUsagePricing,
} from './pricing.ts';
import type { AnalyticsSessionActivity } from './turn-fold.ts';

export interface FinishedAnalyticsSession {
  readonly id: string;
  readonly agent?: string | null;
  /** Display/selector evidence. It is never replaced by transcript evidence. */
  readonly selectedModel?: string | null;
  readonly contextWindow?: number | null;
  readonly harness?: string | null;
  readonly mode?: string | null;
  readonly status?: string | null;
  readonly label?: string | null;
  readonly cwd?: string | null;
  readonly parent?: string | null;
  /** What the ferret was started for, as it said so; absent for a ferret that named none. */
  readonly purpose?: string | null;
  readonly createdAt: string;
  readonly startedAt?: string | null;
  readonly finishedAt: string;
  readonly firstOutputAt?: string | null;
  readonly turns?: number | null;
  readonly contextEndPercent?: number | null;
  readonly stalled: boolean;
  readonly failed: boolean;
  readonly completed: boolean;
  readonly usage?: Omit<AnalyticsTokenUsage, 'createdAt'> | null;
  /**
   * Active time and turns as the session's own transcript records them. Its turn count WINS over
   * `turns` (the daemon's send counter, which never sees a prompt typed straight into the harness), so
   * active time and the turns it is divided by share one definition; `turns` answers only when no
   * transcript could be read.
   */
  readonly activity?: AnalyticsSessionActivity | null;
}

/** Adapter-facing stored form. Extra evidence never leaks into the wire row. */
export interface AnalyticsSessionIndexRecord {
  readonly raw: AnalyticsRawSession;
  readonly finishedAt: string | null;
  readonly displayModelIdentity: AnalyticsModelIdentity | null;
  readonly pricing: AnalyticsUsagePricingSnapshot | null;
}

function instant(value: string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function canonicalInstant(value: string | null | undefined): string | null {
  const parsed = instant(value);
  return parsed === null ? null : new Date(parsed).toISOString();
}

function nonNegativeInteger(value: number | null | undefined): number | null {
  return Number.isSafeInteger(value) && (value ?? -1) >= 0 ? value! : null;
}

function percentage(value: number | null | undefined): number | null {
  return Number.isFinite(value) && (value ?? -1) >= 0 && (value ?? 101) <= 100 ? value! : null;
}

function elapsed(from: string | null | undefined, through: string | null | undefined): number | null {
  const start = instant(from);
  const end = instant(through);
  return start === null || end === null ? null : Math.max(0, end - start);
}

function utcDay(value: string): string | null {
  return canonicalInstant(value)?.slice(0, 10) ?? null;
}

function utcWeek(value: string): string | null {
  const parsed = instant(value);
  if (parsed === null) return null;
  const date = new Date(parsed);
  const daysSinceMonday = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - daysSinceMonday);
  return date.toISOString().slice(0, 10);
}

type AnalyticsTokenFields = Pick<
  AnalyticsRawSession,
  | 'tokens'
  | 'inputTokens'
  | 'outputTokens'
  | 'cachedInputTokens'
  | 'cacheWriteInputTokens'
  | 'cacheWrite5mInputTokens'
  | 'cacheWrite1hInputTokens'
  | 'reasoningTokens'
>;

/** Nothing this daemon could prove. Every column null, and never a zero standing in for one. */
const UNKNOWN_TOKEN_FIELDS: AnalyticsTokenFields = {
  tokens: null,
  inputTokens: null,
  outputTokens: null,
  cachedInputTokens: null,
  cacheWriteInputTokens: null,
  cacheWrite5mInputTokens: null,
  cacheWrite1hInputTokens: null,
  reasoningTokens: null,
};

function tokenFields(usage: FinishedAnalyticsSession['usage']): AnalyticsTokenFields {
  if (usage === null || usage === undefined) return UNKNOWN_TOKEN_FIELDS;

  const inputTokens = nonNegativeInteger(usage.inputTokens);
  const outputTokens = nonNegativeInteger(usage.outputTokens);
  const cachedInputTokens = nonNegativeInteger(usage.cachedInputTokens);
  const cacheWriteInputTokens = nonNegativeInteger(usage.cacheWriteInputTokens);
  const requiredKnown = [inputTokens, outputTokens, cachedInputTokens, cacheWriteInputTokens].every(
    value => value !== null,
  );
  if (!requiredKnown) return UNKNOWN_TOKEN_FIELDS;

  // One meaning (`TurnUsage`): input is uncached only, so the session's total is every count added.
  const tokens = inputTokens! + cachedInputTokens! + cacheWriteInputTokens! + outputTokens!;
  if (!Number.isSafeInteger(tokens)) return UNKNOWN_TOKEN_FIELDS;

  return {
    // Reasoning is already inside `outputTokens`, so it is NOT added again here: `tokens` is what the
    // session billed, and counting the reasoning subset twice would inflate every Codex row.
    tokens,
    inputTokens,
    outputTokens,
    cachedInputTokens,
    cacheWriteInputTokens,
    cacheWrite5mInputTokens: nonNegativeInteger(usage.cacheWrite5mInputTokens),
    cacheWrite1hInputTokens: nonNegativeInteger(usage.cacheWrite1hInputTokens),
    reasoningTokens: nonNegativeInteger(usage.reasoningTokens),
  };
}

/** Convert one authoritative finished-session record into disposable index data. */
export function deriveAnalyticsSessionRecord(
  session: FinishedAnalyticsSession,
  pricingCatalog: readonly AnalyticsPricingRate[],
): AnalyticsSessionIndexRecord {
  const displayModelIdentity = normalizeAnalyticsModelIdentity(
    session.selectedModel,
    analyticsCatalogAliasGroups(pricingCatalog),
  );
  // A cost the fold already priced request by request stands as it is (its provenance is Context's pricing, so no second
  // snapshot from the summed tokens is kept beside it); one it could not price stays unknown, with the token counts' own pricing
  // reason kept beside it so the gap says why; with none stated, the token counts are priced here.
  const folded = session.usage?.costUsdMicros;
  // A model that has no price is kept beside the known part ("at least"), so a person can be told WHICH one is missing.
  const missing = session.usage?.unpriced;
  const counted =
    session.usage === null || session.usage === undefined || (folded !== undefined && folded !== null)
      ? null
      : snapshotAnalyticsUsagePricing({ ...session.usage, createdAt: session.createdAt }, pricingCatalog);
  // The token counts' own reason is the finer one, unless they could name no single model, or miss only the lifetimes of the cache
  // writes: the fold read those request by request, and it says that a price is what is missing.
  const pricing: AnalyticsUsagePricingSnapshot | null =
    missing !== undefined &&
    (counted?.kind !== 'unpriced' ||
      counted.reason === 'missing_pricing_model' ||
      counted.reason === 'missing_anthropic_cache_write_split')
      ? { kind: 'unpriced', identity: normalizeAnalyticsModelIdentity(missing.model), reason: missing.reason }
      : counted;
  const tokens = tokenFields(session.usage);
  const createdAt = canonicalInstant(session.createdAt);
  const finishedAt = canonicalInstant(session.finishedAt);
  const durationStart = canonicalInstant(session.startedAt) ?? createdAt;
  const equivalentApiCostUsdMicros =
    folded !== undefined ? folded : pricing?.kind === 'priced' ? pricing.equivalentApiCostUsdMicros : null;
  const durationMs = elapsed(durationStart, finishedAt);
  const active = session.activity?.activeDurationMs ?? null;
  // Active time is a part of wall time, so it never exceeds it: a transcript that began before the
  // recorded start, or whose clock ran ahead, is bounded by the run it belongs to.
  const activeDurationMs = active === null || durationMs === null ? active : Math.min(active, durationMs);
  const pricingModel =
    counted?.identity?.modelId ??
    (folded === undefined
      ? null
      : (normalizeAnalyticsModelIdentity(session.usage?.pricingModel, analyticsCatalogAliasGroups(pricingCatalog))
          ?.modelId ?? null));

  return {
    raw: {
      id: session.id,
      agent: session.agent ?? null,
      // A ferret started without naming a model is listed under the one its conversation names, never as unknown.
      model: displayModelIdentity?.modelId ?? pricingModel,
      contextWindow: nonNegativeInteger(session.contextWindow) ?? displayModelIdentity?.contextWindow ?? null,
      harness: session.harness ?? null,
      mode: session.mode ?? null,
      status: session.status ?? null,
      label: session.label ?? null,
      cwd: session.cwd ?? null,
      parent: session.parent ?? null,
      purpose: session.purpose ?? null,
      day: utcDay(session.createdAt),
      week: utcWeek(session.createdAt),
      createdAt,
      pricingModel,
      equivalentApiCostUsdMicros,
      ...tokens,
      turns: session.activity?.turns ?? nonNegativeInteger(session.turns),
      durationMs,
      activeDurationMs,
      // Stamped by the query, never stored: the index is this daemon's alone, and its name can change.
      machine: null,
      timeToFirstOutputMs: elapsed(durationStart, session.firstOutputAt),
      contextEndPercent: percentage(session.contextEndPercent),
      stalled: session.stalled,
      failed: session.failed,
      completed: session.completed,
    },
    finishedAt,
    displayModelIdentity,
    pricing,
  };
}
