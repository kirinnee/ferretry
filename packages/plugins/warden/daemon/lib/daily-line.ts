/**
 * THE DAILY LINE (design: build › piece 17): ONE line a day for the owner, through the machine notices the owner already
 * reads. What Warden did that day, and how long the internet was down. A day with nothing to say has no line, and a day
 * never has two (the day's own key is kept, so a restart cannot say it again). The day is the owner's local day: Pacific, the
 * zone every Warden time is shown in (`time.ts`).
 *
 * Pure: no IO, no clock.
 */
import { NOTICE_LINE_LENGTH } from '@ferretry/core-asks/contract/v2';
import type { Outage } from '../../contract/outages.ts';
import type { WardenAction, WardenActionKind } from './protocol.ts';
import { downMsBetween, OUTAGES_KEPT } from './outage.ts';
import type { FleetCredentialView } from './foreign-pack.ts';
import { clipAtWord } from './protocol.ts';
import type { MachineRaise } from './machine-notices.ts';

const OWNER_ZONE = 'America/Los_Angeles';
const DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: OWNER_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const WORDS = new Intl.DateTimeFormat('en-US', { timeZone: OWNER_ZONE, month: 'short', day: 'numeric' });

/** The owner's local day of an instant, `YYYY-MM-DD`. */
export const localDay = (ms: number): string => DAY.format(new Date(ms));

/** The first instant of the owner's local day that `ms` falls in. */
export function dayStartMs(ms: number): number {
  const day = localDay(ms);
  let low = ms - 26 * 3_600_000;
  let high = ms;
  while (high - low > 1) {
    const middle = low + Math.floor((high - low) / 2);
    if (localDay(middle) === day) high = middle;
    else low = middle;
  }
  return high;
}

/** The local day before the one `ms` is in, with its bounds (`end` is the first instant of today). */
export function previousDay(ms: number): { readonly day: string; readonly start: number; readonly end: number } {
  const end = dayStartMs(ms);
  const start = dayStartMs(end - 1);
  return { day: localDay(start), start, end };
}

/** The acts the line counts, by the word it says. A leftover browser, a blessing or a command verdict is not a thing the owner needs counted. */
const COUNTED: Readonly<Partial<Record<WardenActionKind, string>>> = {
  nudge: 'nudged',
  interrupt: 'pressed Escape on',
  stop: 'stopped',
  restart: 'restarted',
  resume: 'resumed',
  revive: 'revived',
  failover: 'moved',
};

/** How long, said short: `45 s`, `12 min`, `3 h 5 min`. `floored` cuts the odd seconds off instead of rounding, and under a second says `under 1 s`: a floor never says more than it knows. */
export function shortSpan(ms: number, floored = false): string {
  const round = floored ? Math.floor : Math.round;
  // A floor that is under a second says so: it never claims the second it has not seen.
  if (floored && ms < 1000) return 'under 1 s';
  if (ms < 60_000) return `${Math.max(1, round(ms / 1000))} s`;
  const minutes = round(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
}

/** A login's weekly reading as the line needs it: how much of the week is used, and when that was read. */
export interface WeeklyReading {
  readonly login: string;
  readonly usedPercent: number | undefined;
  /** An instant (ms) the reading was taken; absent: unknown. */
  readonly readAtMs: number | undefined;
  /** When the week's window resets (ms); absent: not known. A window past its reset is a new week, whatever was read. */
  readonly resetsAtMs?: number | undefined;
}

/** A login is named above this share of its week used (design: limits, case 7). */
const WEEKLY_NAMED_ABOVE_PERCENT = 80;
/**
 * How old a reading may be and still be said. Idle logins are read every 15 minutes, so two hours is a reading that is
 * still the login's own; older, missing or in the future is UNKNOWN, and an unknown number is never said.
 */
const WEEKLY_READING_MAX_AGE_MS = 2 * 3_600_000;

/** The weekly readings of the logins as Logins lists them: the week's used share and when it was read (the weekly window's own stamp, else the row's). */
export function weeklyReadings(rows: readonly Pick<FleetCredentialView, 'id' | 'usage'>[]): readonly WeeklyReading[] {
  return rows.map(row => {
    const stamp = row.usage.at ?? row.usage.provider?.at;
    const readAt = stamp === undefined ? Number.NaN : Date.parse(stamp);
    const resetsAt = row.usage.weekly.resetsAt === undefined ? Number.NaN : Date.parse(row.usage.weekly.resetsAt);
    return {
      login: row.id,
      usedPercent: row.usage.weekly.usedPercent,
      readAtMs: Number.isFinite(readAt) ? readAt : undefined,
      ...(Number.isFinite(resetsAt) ? { resetsAtMs: resetsAt } : {}),
    };
  });
}

/** A share said as it is: whole when whole, else one decimal cut off (never more than it is: 80.4 is not 81, and is not 80 either). */
const share = (percent: number): string => {
  const cut = Math.floor(percent * 10) / 10;
  if (cut <= WEEKLY_NAMED_ABOVE_PERCENT) return `just over ${WEEKLY_NAMED_ABOVE_PERCENT}`;
  return Number.isInteger(cut) ? String(cut) : cut.toFixed(1);
};

/** The logins to name: a fresh weekly reading above the line, the fullest first, each login once. */
function weeklyHigh(readings: readonly WeeklyReading[], nowMs: number): readonly WeeklyReading[] {
  const named = new Map<string, WeeklyReading>();
  for (const reading of readings) {
    const { usedPercent, readAtMs } = reading;
    if (usedPercent === undefined || !Number.isFinite(usedPercent) || usedPercent <= WEEKLY_NAMED_ABOVE_PERCENT)
      continue;
    if (
      readAtMs === undefined ||
      !Number.isFinite(readAtMs) ||
      readAtMs > nowMs ||
      nowMs - readAtMs > WEEKLY_READING_MAX_AGE_MS
    )
      continue;
    if (reading.resetsAtMs !== undefined && Number.isFinite(reading.resetsAtMs) && reading.resetsAtMs <= nowMs)
      continue;
    const before = named.get(reading.login);
    if (before === undefined || (before.usedPercent ?? 0) < usedPercent) named.set(reading.login, reading);
  }
  return [...named.values()].toSorted((left, right) => (right.usedPercent ?? 0) - (left.usedPercent ?? 0));
}

/** What the line says of the downtime: exact, or (the ledger lost its oldest entries) a floor, which under a second is not "at least" anything. */
function downSaid(down: number, capped: boolean): string {
  if (!capped) return shortSpan(down);
  const floor = shortSpan(down, true);
  return floor === 'under 1 s' ? `${floor} that Warden can still count` : `at least ${floor}`;
}

export interface DayFacts {
  readonly day: string;
  readonly start: number;
  readonly end: number;
  readonly actions: readonly WardenAction[];
  readonly outages: readonly Outage[];
  /** The logins' weekly readings now; absent or unreadable: none are named. */
  readonly weekly?: readonly WeeklyReading[];
  readonly nowMs: number;
}

/** The line for one finished day, or `undefined` when Warden did nothing the line counts and the internet stayed up. */
export function dailyLine(facts: DayFacts): MachineRaise | undefined {
  const counts = new Map<string, number>();
  for (const action of facts.actions) {
    const word = COUNTED[action.action];
    const at = Date.parse(action.at);
    if (
      word === undefined ||
      action.outcome !== 'done' ||
      action.actor === 'owner' ||
      !(at >= facts.start && at < facts.end)
    )
      continue;
    counts.set(word, (counts.get(word) ?? 0) + 1);
  }
  const down = downMsBetween(facts.outages, facts.start, facts.end, facts.nowMs);
  // The ledger keeps the newest outages only: once it is full and its oldest begins after the day did, an older outage of that day may be gone.
  const capped =
    facts.outages.length >= OUTAGES_KEPT && (facts.outages[0]?.since ?? Number.POSITIVE_INFINITY) > facts.start;
  const high = weeklyHigh(facts.weekly ?? [], facts.nowMs);
  if (counts.size === 0 && down === 0 && high.length === 0) return undefined;
  const did = [...counts].map(([word, count]) => `${word} ${count}`);
  const said = [
    did.length === 0 ? undefined : `Warden ${did.join(', ')}.`,
    down === 0 ? undefined : `The internet was down for ${downSaid(down, capped)}.`,
    high.length === 0
      ? undefined
      : `Above ${WEEKLY_NAMED_ABOVE_PERCENT} % of the week used: ${high.map(r => `${r.login} ${share(r.usedPercent ?? 0)} %`).join(', ')}.`,
  ].filter(part => part !== undefined);
  const when = WORDS.format(new Date(facts.start));
  return {
    title: `Warden on ${when}`,
    // One point per line in the details; the sentence the card shows is the same words, cut at a word if the day was a long one.
    subject: said.join('\n'),
    why: clipAtWord(said.join(' '), NOTICE_LINE_LENGTH),
    howToResolve: 'Nothing to answer. This is the one line Warden sends for that day.',
    notice: true,
  };
}

/** The raise key of one day's line: one per day, so a day can never be said twice. */
export const dailyLineRef = (day: string): string => `warden:daily-line:${day}`;
