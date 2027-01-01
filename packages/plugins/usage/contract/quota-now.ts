/**
 * WHAT A LOGIN'S FEED ROW SAYS NOW. A row is a reading, and a reading is from a moment: the window it is about may have refilled since.
 * Every surface that draws or judges a row (the side bar, the composer's rings, Info, New ferret, the move page, `/metrics`) asks
 * here, and here asks Logins' one rule (`quotaMeaning`), so no two of them can say different things about one login.
 *
 *   - A window that has refilled has NO number: neither its old percent nor "100% left", because nobody has read it since.
 *   - "At limit" ends with the window it came from. A limit the maker put a time on ends at that time.
 *   - A number always has an age, when anybody knows it.
 */
import { type LoginUsageWindow, type QuotaMeaning, quotaMeaning, readAge } from '@ferretry/plugin-logins/contract';
import { instantFromEpochMs } from '@ferretry/std';

/** The part of a feed row that says what was used; each fact as the feed carries it, absent or `null` when nobody knows it. */
export interface QuotaFacts {
  readonly fiveHourPercent?: number | null | undefined;
  readonly weeklyPercent?: number | null | undefined;
  readonly fiveHourResetAt?: number | null | undefined;
  readonly weeklyResetAt?: number | null | undefined;
  readonly retryAt?: number | null | undefined;
  readonly readAt?: string | undefined;
  readonly atLimit?: boolean | undefined;
}

export interface QuotaNow {
  readonly fiveHour: QuotaMeaning;
  readonly weekly: QuotaMeaning;
  /** Whether the limit the row speaks of still holds. */
  readonly atLimit: boolean;
  /** "9 h ago": how old the reading is; absent when nobody knows when it was read. */
  readonly age?: string;
  /** Whether the reading is an hour old or more: from there a surface with little room says its age too. */
  readonly old: boolean;
}

/** From this age on a number says how old it is even where there is little room: the hour the Status page uses. */
const OLD_MS = 3_600_000;
/** The last instant a date can name. */
const LAST_MS = 8.64e15;

const windowOf = (percent: number | null | undefined, resetAt: number | null | undefined): LoginUsageWindow => ({
  ...(typeof percent === 'number' && Number.isFinite(percent) ? { usedPercent: percent } : {}),
  ...(typeof resetAt === 'number' && Math.abs(resetAt) <= LAST_MS ? { resetsAt: instantFromEpochMs(resetAt) } : {}),
});

/** Whether the limit a row speaks of is over: its own time has come, or every window that was full has refilled. */
function limitIsOver(row: QuotaFacts, fiveHour: QuotaMeaning, weekly: QuotaMeaning, nowMs: number): boolean {
  if (typeof row.retryAt === 'number') return row.retryAt <= nowMs;
  const full = [
    [row.fiveHourPercent, fiveHour],
    [row.weeklyPercent, weekly],
  ] as const;
  const spent = full.filter(([percent]) => typeof percent === 'number' && percent >= 100);
  return spent.length > 0 && spent.every(([, meaning]) => meaning.kind === 'refilled');
}

export function quotaNow(row: QuotaFacts, nowMs: number): QuotaNow {
  const fiveHour = quotaMeaning(windowOf(row.fiveHourPercent, row.fiveHourResetAt), row.readAt, nowMs, 'fiveHour');
  const weekly = quotaMeaning(windowOf(row.weeklyPercent, row.weeklyResetAt), row.readAt, nowMs, 'weekly');
  const age = readAge(row.readAt, nowMs);
  return {
    fiveHour,
    weekly,
    atLimit: row.atLimit === true && !limitIsOver(row, fiveHour, weekly, nowMs),
    ...(age === undefined ? {} : { age }),
    old: age !== undefined && nowMs - Date.parse(row.readAt ?? '') >= OLD_MS,
  };
}

/**
 * The row with what is no longer true taken out: a refilled window without its number and its time, and `atLimit` as it stands now.
 * For a reader that keeps the row's own shape (a scraper, a chip).
 */
export function rowNow<T extends QuotaFacts>(row: T, nowMs: number): T {
  const now = quotaNow(row, nowMs);
  const next: T = { ...row };
  const drop = next as { -readonly [key in keyof QuotaFacts]: QuotaFacts[key] };
  if (now.fiveHour.kind === 'refilled') {
    delete drop.fiveHourPercent;
    delete drop.fiveHourResetAt;
  }
  if (now.weekly.kind === 'refilled') {
    delete drop.weeklyPercent;
    delete drop.weeklyResetAt;
  }
  if (row.atLimit !== undefined) drop.atLimit = now.atLimit;
  return next;
}
