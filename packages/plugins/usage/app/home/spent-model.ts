/**
 * WHAT "SPENT TODAY" SAYS, as pure functions of the daemon's own `sum by (day)` (one request per calendar month the seven days touch;
 * the answer is a handful of rows, never a page of sessions).
 *
 * Unknown is not zero. A day with no session is a true "$0". A day whose sessions carry no price says so in its words and has no
 * bar; a day where only some sessions are priced is "at least" what they cost. The week's total is "at least" whenever a day is.
 *
 * A day's own row says when some of its sessions have no price, so the counts of the whole index add nothing to it (some sessions
 * never have a token count: comparing those two totals would say "at least" for ever). Only an index that has never been filled and
 * is being filled now knows nothing: a day it lists nothing for is then unknown. An answer that is not an aggregate is a failure,
 * never a zero.
 */
import {
  type AnalyticsAggregateResult,
  type AnalyticsIndexStatus,
  type AnalyticsResponse,
  oldCountsOf,
} from '../../contract/index.ts';

type DayCost =
  /** The day's cost, exact; `0` when the day had no session. */
  | { readonly kind: 'exact'; readonly usd: number }
  /** Some sessions had no price, or a cost that is only a floor: the day cost at least this. */
  | { readonly kind: 'atLeast'; readonly usd: number }
  /** There were sessions and none could be priced. */
  | { readonly kind: 'unpriced' }
  /** The index is on its first pass and holds nothing for this day yet. */
  | { readonly kind: 'unknown' };

interface SpentDay {
  readonly key: string;
  /** One letter of the weekday: "M". */
  readonly letter: string;
  /** "Mon Dec 21: $6.02". */
  readonly words: string;
  /** The bar's height: what is known, never a guess. */
  readonly value: number;
  readonly cost: DayCost;
}

export interface SpentWeek {
  readonly days: readonly SpentDay[];
  /** Today's figure, as the big number says it; `null` when today is unknown. */
  readonly figure: string | null;
  /** True when today's figure is a lower bound. */
  readonly figureAtLeast: boolean;
  /**
   * "$31.40 in 7 days", "at least $31.40 in 7 days"; `null` when no day could be priced. While sessions of these months are still to
   * be counted again it says "~$31.40 in 7 days, still being counted": the old numbers in it may be too high. Where old
   * numbers stay for good (their conversation is gone) it says "~$31.40 in 7 days".
   */
  readonly weekWords: string | null;
}

const usdWordsCents = (usd: number): string => `$${usd.toFixed(2)}`;
/** A true zero is "$0", every other amount has its cents. */
const figureWords = (usd: number): string => (usd === 0 ? '$0' : usdWordsCents(usd));

const LETTERS = 'SMTWTFS';

/** "Mon Dec 21": the calendar day itself, which has no zone of its own. */
export const dayWords = (day: string): string => {
  const at = new Date(`${day}T00:00:00Z`);
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' })
      .formatToParts(at)
      .map(part => [part.type, part.value]),
  );
  return `${parts['weekday']} ${parts['month']} ${parts['day']}`;
};

/** The daemon's index is on its very first pass: it has stored nothing yet, so an empty day is not a quiet day. */
const indexFilling = (index: AnalyticsIndexStatus): boolean =>
  index.refreshing === true && index.lastTokenRefreshAt === undefined;

const costOf = (row: AnalyticsAggregateResult | undefined, filling: boolean): DayCost => {
  if (row === undefined || row.sessions === 0) return filling ? { kind: 'unknown' } : { kind: 'exact', usd: 0 };
  const measure = row.equivalentApiCostUsdMicros;
  // A day with a session whose cost is only a floor is "at least", never an exact figure.
  if (measure.value !== null)
    return row.costFloors === undefined
      ? { kind: 'exact', usd: measure.value / 1_000_000 }
      : { kind: 'atLeast', usd: measure.value / 1_000_000 };
  if (measure.knownSum !== undefined && measure.knownSum > 0)
    return { kind: 'atLeast', usd: measure.knownSum / 1_000_000 };
  return { kind: 'unpriced' };
};

const wordsOf = (day: string, cost: DayCost): string => {
  const head = `${dayWords(day)}:`;
  if (cost.kind === 'exact') return `${head} ${figureWords(cost.usd)}`;
  if (cost.kind === 'atLeast') return `${head} at least ${usdWordsCents(cost.usd)}`;
  if (cost.kind === 'unknown') return `${head} not available yet`;
  return `${head} no price for its sessions`;
};

/** The answers of every month read folded into one row per requested day, today last. */
export function spentWeek(answers: readonly AnalyticsResponse[], days: readonly string[]): SpentWeek {
  const byDay = new Map<string, AnalyticsAggregateResult>();
  let filling = false;
  let waiting = 0;
  let kept = 0;
  for (const answer of answers) {
    // A raw answer says nothing about a day's cost: reading it as "no session" would draw a false $0.
    if (answer.kind !== 'aggregate') throw new Error('expected a sum by day');
    if (indexFilling(answer.index)) filling = true;
    const old = oldCountsOf(answer.scope);
    waiting += old.waiting;
    kept += old.kept;
    for (const row of answer.results) {
      const day = row.labels['day'];
      if (typeof day === 'string') byDay.set(day, row);
    }
  }
  const spent: SpentDay[] = days.map(key => {
    const cost = costOf(byDay.get(key), filling);
    return {
      key,
      letter: LETTERS[new Date(`${key}T00:00:00Z`).getUTCDay()] ?? '',
      words: wordsOf(key, cost),
      value: cost.kind === 'unpriced' || cost.kind === 'unknown' ? 0 : cost.usd,
      cost,
    };
  });
  const today = spent.at(-1)?.cost;
  const known = spent.filter(day => day.cost.kind !== 'unpriced' && day.cost.kind !== 'unknown');
  const lower = spent.some(day => day.cost.kind !== 'exact');
  const total = spent.reduce((sum, day) => sum + day.value, 0);
  return {
    days: spent,
    figure:
      today === undefined || today.kind === 'unpriced' || today.kind === 'unknown' ? null : figureWords(today.usd),
    figureAtLeast: today?.kind === 'atLeast',
    weekWords:
      known.length === 0
        ? null
        : waiting + kept > 0
          ? `~${usdWordsCents(total)} in ${String(days.length)} days${waiting > 0 ? ', still being counted' : ''}`
          : `${lower ? 'at least ' : ''}${usdWordsCents(total)} in ${String(days.length)} days`,
  };
}
