/**
 * THE DAILY LINE (design: build › piece 17): ONE line a day for the owner, through the machine notices the owner already
 * reads. What Warden did that day, and how long the internet was down. A day with nothing to say has no line, and a day
 * never has two (the day's own key is kept, so a restart cannot say it again). The day is the owner's local day: Pacific, the
 * zone every Warden time is shown in (`time.ts`).
 *
 * Pure: no IO, no clock.
 */
import type { Outage } from '../../contract/outages.ts';
import type { WardenAction, WardenActionKind } from './protocol.ts';
import { downMsBetween, OUTAGES_KEPT } from './outage.ts';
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
  if (counts.size === 0 && down === 0) return undefined;
  const did = [...counts].map(([word, count]) => `${word} ${count}`);
  const said = [
    did.length === 0 ? undefined : `Warden ${did.join(', ')}.`,
    down === 0 ? undefined : `The internet was down for ${downSaid(down, capped)}.`,
  ].filter(part => part !== undefined);
  const when = WORDS.format(new Date(facts.start));
  return {
    title: `Warden on ${when}`,
    subject: `${when}: ${said.join(' ')}`,
    why: said.join(' '),
    howToResolve: 'Nothing to answer. This is the one line Warden sends for that day.',
    notice: true,
  };
}

/** The raise key of one day's line: one per day, so a day can never be said twice. */
export const dailyLineRef = (day: string): string => `warden:daily-line:${day}`;
