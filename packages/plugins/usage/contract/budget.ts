/** Spend budgets (docs/budgets.md): periods, levels, pauses, wire shapes, events and `config/usage.yaml`. A day starts at local midnight and a week at Monday 00:00 in the machine's zone; the clock, zone and spend are the caller's. */
import { defineConfig, defineEvent, type Loosens } from '@ferretry/kernel/contract';
import {
  type Budget,
  BUDGET_PERIODS,
  type BudgetLimit,
  BudgetLimitSchema,
  BudgetSchema,
  LoginBudgetSchema,
} from '@ferretry/plugin-logins/contract';
import { z } from 'zod';
import { LoginIdSchema, NonEmptyStringSchema } from './common.ts';

export { type Budget, BUDGET_PERIODS, type BudgetLimit, BudgetLimitSchema, BudgetSchema };
export type BudgetPeriod = (typeof BUDGET_PERIODS)[number];

export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

export const TimeZoneSchema = z
  .string()
  .min(1)
  .refine(isTimeZone, { message: 'write "timeZone" as an IANA time zone, such as America/Los_Angeles or UTC' });

// ── Periods ──────────────────────────────────────────────────────────────────────────────────────

const DAY_MS = 86_400_000;
const WEEKDAYS: Readonly<Record<string, number>> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatterFor(zone: string): Intl.DateTimeFormat {
  let made = formatters.get(zone);
  if (made === undefined) {
    made = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
      weekday: 'short',
    });
    formatters.set(zone, made);
  }
  return made;
}

/** The wall clock in `zone` at `ms`; `weekday` is 0 = Monday … 6 = Sunday. */
function localParts(ms: number, zone: string) {
  const parts: Record<string, string> = {};
  for (const part of formatterFor(zone).formatToParts(ms)) parts[part.type] = part.value;
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WEEKDAYS[parts.weekday ?? 'Mon'] ?? 0,
  };
}

/** How far `zone` is ahead of UTC at `ms`, in whole seconds' milliseconds. */
function zoneOffsetMs(ms: number, zone: string): number {
  const local = localParts(ms, zone);
  return (
    Date.UTC(local.year, local.month - 1, local.day, local.hour, local.minute, local.second) -
    Math.floor(ms / 1000) * 1000
  );
}

/** When a transition skips midnight (a zone that moves its clocks at 00:00) the day begins at the first instant on that date. */
function localMidnightMs(year: number, month: number, day: number, zone: string): number {
  const wall = Date.UTC(year, month - 1, day);
  let guess = wall - zoneOffsetMs(wall, zone);
  guess = wall - zoneOffsetMs(guess, zone);
  const landed = localParts(guess, zone);
  if (Date.UTC(landed.year, landed.month - 1, landed.day) < wall)
    return guess + (DAY_MS - ((landed.hour * 60 + landed.minute) * 60 + landed.second) * 1000);
  return guess;
}

function addDays(year: number, month: number, day: number, days: number): [number, number, number] {
  const moved = new Date(Date.UTC(year, month - 1, day + days));
  return [moved.getUTCFullYear(), moved.getUTCMonth() + 1, moved.getUTCDate()];
}

export interface BudgetSpan {
  readonly startMs: number;
  readonly endMs: number;
}

/** The daily or weekly period `nowMs` falls in, in `zone`. DST-safe: a day may be 23 or 25 hours long. */
export function budgetSpan(period: BudgetPeriod, nowMs: number, zone: string): BudgetSpan {
  const local = localParts(nowMs, zone);
  const start = addDays(local.year, local.month, local.day, period === 'daily' ? 0 : -local.weekday);
  const end = addDays(...start, period === 'daily' ? 1 : 7);
  return { startMs: localMidnightMs(...start, zone), endMs: localMidnightMs(...end, zone) };
}

// ── Levels and pauses ────────────────────────────────────────────────────────────────────────────

/** Best to worst. */
export const BUDGET_LEVELS = ['ok', 'over_trigger', 'over_hard'] as const;
export type BudgetLevel = (typeof BUDGET_LEVELS)[number];

/** Reaching a limit exactly counts as over it. */
export function budgetLevel(limit: BudgetLimit, spentUsd: number): BudgetLevel {
  if (limit.hard !== undefined && spentUsd >= limit.hard) return 'over_hard';
  if (limit.trigger !== undefined && spentUsd >= limit.trigger) return 'over_trigger';
  return 'ok';
}

export const worseBudgetLevel = (left: BudgetLevel, right: BudgetLevel): BudgetLevel =>
  BUDGET_LEVELS.indexOf(left) >= BUDGET_LEVELS.indexOf(right) ? left : right;

/** Carries NO running amount: a figure that moved with every request would republish the fleet every minute. */
export const PauseSchema = z.strictObject({
  period: z.enum(['daily', 'weekly']),
  level: z.enum(['over_trigger', 'over_hard']),
  limitUsd: z.number().finite().positive(),
  resetsAtMs: z.number().finite().nonnegative(),
  timeZone: NonEmptyStringSchema,
});
export type Pause = z.infer<typeof PauseSchema>;

export const usdWords = (amount: number): string => `$${amount.toFixed(2)}`;

/** `Sat 00:00 (America/Los_Angeles)` */
export function budgetResetWords(resetsAtMs: number, zone: string): string {
  const text = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(resetsAtMs);
  return `${text} (${zone})`;
}

/** "over its daily budget on this machine (its $40.00 trigger) until Sat 00:00 (UTC)". */
export function pausePhrase(hold: Pause): string {
  const limit = hold.level === 'over_hard' ? 'hard limit' : 'trigger';
  return `over its ${hold.period} budget on this machine (its ${usdWords(hold.limitUsd)} ${limit}) until ${budgetResetWords(hold.resetsAtMs, hold.timeZone)}`;
}

export function periodPause(
  period: BudgetPeriod,
  limit: BudgetLimit,
  spentUsd: number,
  span: BudgetSpan,
  timeZone: string,
): Pause | undefined {
  const level = budgetLevel(limit, spentUsd);
  if (level === 'ok') return undefined;
  const limitUsd = (level === 'over_hard' ? limit.hard : limit.trigger) as number;
  return { period, level, limitUsd, resetsAtMs: span.endMs, timeZone };
}

/** The worse level speaks for a login; of two equal levels the longer one, so a moved ferret is not told "back tomorrow" wrongly. */
export function strongerPause(left: Pause | undefined, right: Pause | undefined): Pause | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  if (left.level !== right.level) return worseBudgetLevel(left.level, right.level) === left.level ? left : right;
  return right.resetsAtMs > left.resetsAtMs ? right : left;
}

// ── State files and wire shapes ──────────────────────────────────────────────────────────────────

/** `state/usage/pauses.json`: kept so a restart starts from them. */
export const PausesFileSchema = z.strictObject({ pauses: z.record(z.string(), PauseSchema) });
/** `state/usage/pause-told.json`: which (login, period, period start) the owner was told about; never twice. */
export const PauseToldFileSchema = z.strictObject({ told: z.array(z.string()) });

export const LoginPauseSchema = z.strictObject({ login: LoginIdSchema, pause: PauseSchema, phrase: z.string() });
export type LoginPause = z.infer<typeof LoginPauseSchema>;

export const BudgetStandingSchema = z.strictObject({
  login: LoginIdSchema,
  budget: LoginBudgetSchema,
  pause: LoginPauseSchema.optional(),
});
export type BudgetStanding = z.infer<typeof BudgetStandingSchema>;

/** `GET /v1/usage/budgets`: empty until the meter has read once. */
export const BudgetsViewSchema = z.strictObject({ budgets: z.array(BudgetStandingSchema).readonly() });
export type BudgetsView = z.infer<typeof BudgetsViewSchema>;

/** What a FERRET reads: whether each login is paused, never an amount or level (those derive from every ferret on the login). */
export const FerretBudgetsViewSchema = z.strictObject({
  budgets: z.array(z.strictObject({ login: LoginIdSchema, paused: z.boolean() })).readonly(),
});
export type FerretBudgetsView = z.infer<typeof FerretBudgetsViewSchema>;

// ── Events: wake-ups published after the write landed; the truth is `UsageApi` ──────────────────

export const LoginPaused = defineEvent(
  'usage.login-paused',
  z.strictObject({
    login: LoginIdSchema,
    level: z.enum(['over_trigger', 'over_hard']),
    period: z.enum(['daily', 'weekly']),
  }),
);
export const LoginResumed = defineEvent('usage.login-resumed', z.strictObject({ login: LoginIdSchema }));
export const InsightsChanged = defineEvent('usage.insights-changed', z.strictObject({}));
/** A login passed its hard limit; `ref` is stable per login and period start, so the owner's list never holds it twice. */
export const BudgetReached = defineEvent(
  'usage.budget-reached',
  z.strictObject({
    ref: z.string().min(1),
    login: LoginIdSchema,
    period: z.enum(['daily', 'weekly']),
    ferret: z.string().min(1),
    title: z.string().min(1),
    summary: z.string().min(1),
    body: z.string().min(1),
  }),
);

// ── config/usage.yaml ────────────────────────────────────────────────────────────────────────────

export const UsageFileSchema = z.strictObject({
  budgets: z.record(z.string().regex(/^[a-z0-9][a-z0-9-]*$/u), BudgetSchema).optional(),
  timeZone: TimeZoneSchema.optional(),
  publicFeed: z.boolean().optional(),
});
export type UsageFile = z.infer<typeof UsageFileSchema>;

const raised = (before: number, after: number, what: string): readonly string[] =>
  after > before ? [`${what} goes up from ${String(before)} to ${String(after)}`] : [];

/** Loosening: a limit up or removed, ANY time-zone change, the public feed switched on. Adding or lowering a limit tightens. */
export const usageLoosens: Loosens<UsageFile> = (before, after) => {
  const sentences: string[] = [];
  for (const [id, was] of Object.entries(before?.budgets ?? {})) {
    const now = after?.budgets?.[id];
    for (const period of BUDGET_PERIODS)
      for (const level of ['trigger', 'hard'] as const) {
        const had = was[period]?.[level];
        if (had === undefined) continue;
        const what = `login "${id}"'s ${period} ${level === 'hard' ? 'hard limit' : 'trigger'} in dollars`;
        const has = now?.[period]?.[level];
        if (has === undefined) sentences.push(`${what} is removed (was ${String(had)})`);
        else sentences.push(...raised(had, has, what));
      }
  }
  // Any zone change is held: moving from the host's zone to one where the next day has begun would lift a hold unseen.
  if (after?.timeZone !== before?.timeZone)
    sentences.push(
      `budgets now reset in ${after?.timeZone ?? "the host's time zone"} instead of ${before?.timeZone ?? "the host's time zone"}`,
    );
  if (before?.publicFeed !== true && after?.publicFeed === true)
    sentences.push('the usage feed is served to callers with no credential');
  return sentences;
};

export const USAGE_CONFIG = defineConfig({
  file: 'usage.yaml',
  schema: UsageFileSchema,
  axis: 'configure',
  loosens: usageLoosens,
});
