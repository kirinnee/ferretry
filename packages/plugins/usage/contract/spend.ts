/** What was spent and what is left: the account-health feed, provider readings, today's spend and the live cost view. */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { LoginUsageSchema, ProviderQuotaBalanceSchema } from '@ferretry/plugin-logins/contract';
import { z } from 'zod';
import { InstantSchema, LoginIdSchema, NonNegativeFiniteSchema } from './common.ts';

const Count = z.number().int().nonnegative();
const Percent = z.number().finite().min(0).max(100);

// ── The feed: `GET /v1/usage`, and `/usage` + `/metrics` while the machine serves them publicly ─────────────────────────

export const AccountAvailabilitySchema = z.enum(['available', 'unavailable']);
/** `spend_limit` is a pause (a budget): the login is held, not broken. */
export const AccountUnavailableReasonSchema = z.enum(['cooldown', 'spend_limit', 'auth', 'provider', 'no_credentials']);

/** One upstream account-health row (epoch-millisecond reset times); the field names are what scripts and the app parse. */
export const AccountUsageSchema = z.object({
  agent: z.string().min(1),
  provider: z.string().optional(),
  ok: z.boolean().optional(),
  usageBased: z.boolean().optional(),
  availability: AccountAvailabilitySchema.optional(),
  unavailable: z.boolean().optional(),
  unavailableReason: AccountUnavailableReasonSchema.optional(),
  retryAt: NonNegativeFiniteSchema.nullable().optional(),
  atLimit: z.boolean().optional(),
  authOk: z.boolean().optional(),
  fiveHourPercent: Percent.nullable().optional(),
  weeklyPercent: Percent.nullable().optional(),
  fiveHourResetAt: NonNegativeFiniteSchema.nullable().optional(),
  weeklyResetAt: NonNegativeFiniteSchema.nullable().optional(),
  /** An environment login's prepaid credit, when its provider reports one. */
  balance: ProviderQuotaBalanceSchema.optional(),
  /** Equivalent cost this month from this machine's transcripts, when no provider endpoint answers. */
  spendUsd: NonNegativeFiniteSchema.optional(),
});
export type AccountUsage = z.infer<typeof AccountUsageSchema>;

/** What an authenticated reader is served: an ISO instant and an explicit stale flag. */
export const UsageAccountViewSchema = z.object({
  agent: z.string().min(1),
  usageBased: z.boolean().optional(),
  provider: z.string().optional(),
  availability: AccountAvailabilitySchema.optional(),
  unavailable: z.boolean().optional(),
  unavailableReason: AccountUnavailableReasonSchema.optional(),
  retryAt: NonNegativeFiniteSchema.optional(),
  fiveHourPercent: Percent.optional(),
  weeklyPercent: Percent.optional(),
  fiveHourResetAt: NonNegativeFiniteSchema.optional(),
  weeklyResetAt: NonNegativeFiniteSchema.optional(),
  atLimit: z.boolean().optional(),
  authOk: z.boolean().optional(),
  balance: ProviderQuotaBalanceSchema.optional(),
  spendUsd: NonNegativeFiniteSchema.optional(),
});

export type UsageAccountView = z.infer<typeof UsageAccountViewSchema>;

export const UsageFeedViewSchema = z.object({
  at: InstantSchema.optional(),
  stale: z.boolean(),
  accounts: z.array(UsageAccountViewSchema),
});
export type UsageFeedView = z.infer<typeof UsageFeedViewSchema>;

// ── Provider readings ────────────────────────────────────────────────────────────────────────────

export const BUSY_USAGE_READ_MS = 15_000;
export const IDLE_USAGE_READ_MS = 60 * 60_000;

export const UsageReadingsRequestSchema = z.strictObject({
  logins: z.array(LoginIdSchema).max(256),
  busy: z.array(LoginIdSchema).max(256),
});
export interface UsageReadingsRequest {
  readonly logins: readonly string[];
  readonly busy: readonly string[];
}

/** Only provider endpoint measurements supply `freshAt`; cached-native readings never do. */
export const UsageLoginReadingSchema = z.strictObject({
  login: LoginIdSchema,
  reading: LoginUsageSchema.optional(),
  freshAt: InstantSchema.optional(),
  source: z.enum(['provider', 'cached-native']),
});
export type UsageLoginReading = z.infer<typeof UsageLoginReadingSchema>;

// ── Spent today ──────────────────────────────────────────────────────────────────────────────────

/** More folders than this is `unknown`: a bound on the work one read does. */
export const SPENT_TODAY_MAX_FOLDERS = 64;

/** A session counts for a folder when its working directory IS or lies BELOW it, by whole path segments in code (never a glob); one matching several folders counts once. */
export interface SpentTodayRequest {
  /** Absent: every session on the machine. Present and empty: `unknown`. */
  readonly folders?: readonly string[];
  /** The IANA zone whose calendar day is "today". */
  readonly tz: string;
}

/** Whole USD micros, or WHY not: `unknown` is never zero (a caller must not treat the day as free), and `unpriced` sessions make `micros` a lower bound. */
export const SpentTodaySchema = z.union([
  z.strictObject({ micros: Count, unpriced: Count }),
  z.strictObject({ unknown: z.string().min(1) }),
]);
export type SpentToday = z.infer<typeof SpentTodaySchema>;

// ── Live cost: `GET /v1/usage/cost[?under=<ferret>]` ─────────────────────────────────────────────

const COST_WINDOW_KEYS = ['1h', '24h', '7d'] as const;

/** EVERY NUMBER IS AN API-EQUIVALENT ESTIMATE at list prices, never a bill: `unpricedCalls` are NOT in `usdMicros`, so a non-zero count makes it a floor. */
const CostFigureSchema = z.strictObject({ usdMicros: Count, calls: Count, unpricedCalls: Count });
export type CostFigure = z.infer<typeof CostFigureSchema>;

const CostWindowsSchema = z.strictObject({ '1h': CostFigureSchema, '24h': CostFigureSchema, '7d': CostFigureSchema });
export type CostWindows = z.infer<typeof CostWindowsSchema>;
/** Windows in which a session lost calls to its cell cap: those figures are floors. */
const Floor = z.array(z.enum(COST_WINDOW_KEYS)).readonly().optional();

const CostRowSchema = z.strictObject({
  id: z.string(),
  label: z.string(),
  sessions: Count,
  windows: CostWindowsSchema,
  floor: Floor,
});

export type CostRow = z.infer<typeof CostRowSchema>;

const CostSessionSchema = z.strictObject({
  id: FerretIdSchema,
  name: z.string(),
  /** The root of its lineage (itself for a lead). */
  lead: FerretIdSchema,
  login: z.string().nullable(),
  state: z.string(),
  /** `partial` was read only so far: a FLOOR, and with no call counted yet NO figure, not a zero. `pending` and `unreadable` say why in `note`. */
  status: z.enum(['read', 'partial', 'pending', 'unreadable']),
  note: z.string().optional(),
  windows: CostWindowsSchema,
  floor: Floor,
  /** Its whole run so far, when its transcript has been read. */
  total: CostFigureSchema.nullable(),
});

export type CostSession = z.infer<typeof CostSessionSchema>;

export const LiveCostSchema = z.strictObject({
  v: z.literal(1),
  computedAt: InstantSchema,
  estimate: z.literal(true),
  note: z.string(),
  windows: CostWindowsSchema,
  floor: Floor,
  sessions: z.array(CostSessionSchema).readonly(),
  leads: z.array(CostRowSchema).readonly(),
  logins: z.array(CostRowSchema).readonly(),
  models: z.array(CostRowSchema).readonly(),
  /** How much of what was asked has been read, and why not all of it (absent when all). */
  coverage: z.strictObject({
    sessions: Count,
    /** Sessions with figures: read whole, or `partial`. */
    read: Count,
    partial: Count,
    pending: Count,
    unreadable: Count,
    /** Left out of `sessions` to bound the answer; every total still counts them. */
    omitted: Count,
    /** Never asked for: the daemon keeps figures for at most 2 000 sessions. Their cost is NOT in any total. */
    notAsked: Count,
    why: z.string().optional(),
  }),
});
export type LiveCost = z.infer<typeof LiveCostSchema>;
type Coverage = LiveCost['coverage'];

export const LIVE_COST_NOTE =
  'An API-equivalent estimate: each call’s tokens at list prices, not a bill. A call with no price is counted apart and its cost is left out.';

/** `unpriced` means no call had a price: there is NO dollar figure, and printing $0 would say the opposite of what is known. */
export function figureKind(
  figure: Pick<CostFigure, 'calls' | 'unpricedCalls'>,
): 'none' | 'priced' | 'floor' | 'unpriced' {
  if (figure.calls === 0) return 'none';
  if (figure.unpricedCalls >= figure.calls) return 'unpriced';
  return figure.unpricedCalls > 0 ? 'floor' : 'priced';
}

export const sessionsMissing = (coverage: Coverage): number =>
  coverage.pending + coverage.unreadable + coverage.notAsked;

/** Some session in the total was read only partly: what it holds of it is a floor, and may be nothing yet. */
export const partlyRead = (coverage: Coverage): boolean => coverage.partial > 0;

/** No session was read at all: every total is empty because nothing was looked at, not because nothing was spent. */
export const nothingRead = (coverage: Coverage): boolean => coverage.sessions > 0 && coverage.read === 0;

/** `coverage` is given for a TOTAL only; a partly read figure with no counted call is "not counted yet", never ~$0, and with calls it is a floor. */
export function costWords(
  figure: CostFigure,
  coverage: Coverage | undefined,
  usd: (micros: number) => string,
  detail = false,
  partial = false,
): string {
  if (coverage !== undefined && nothingRead(coverage))
    return coverage.unreadable === coverage.sessions ? 'not readable' : 'not read yet';
  const kind = figureKind(figure);
  const partly = partial || (coverage !== undefined && partlyRead(coverage));
  if (kind === 'none' && partly) return 'not counted yet';
  if (kind === 'unpriced')
    return detail ? `no price for these ${String(figure.calls)} calls` : `unpriced (${String(figure.calls)})`;
  const floor = kind === 'floor' || partly || (coverage !== undefined && sessionsMissing(coverage) > 0);
  const priced = figure.calls - figure.unpricedCalls;
  const parts = detail && kind === 'floor' ? ` (${String(priced)} of ${String(figure.calls)} calls priced)` : '';
  return `~${usd(figure.usdMicros)}${floor ? '*' : ''}${parts}`;
}
