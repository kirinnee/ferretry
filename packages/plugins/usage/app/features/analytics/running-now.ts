/**
 * "RUNNING NOW" over the Insights numbers. Insights counts only ferrets that ENDED, so the ones still running are one honest line on
 * top, from `GET /v1/usage/cost` (the same figures Context prices), and they join the numbers below when they end.
 *
 * When the answers of Insights themselves carried the running ferrets (`running=true`), the line says they ARE in the numbers below
 * (striped), and a second line says how many could not be counted yet. The two never say the same ferrets are both in and out.
 *
 * Pure and total. A figure that is not known is said, never shown as 0: a running ferret whose transcript has not been read has no
 * cost yet, a list that was cut may hold more running ferrets than it names, and a machine that did not answer is named.
 */
import { type AnalyticsRunning, figureKind, type LiveCost } from '../../../contract/index.ts';
import { usdText } from '../context/format.ts';

/** One machine's answer, or why there is none. */
export type CostRead =
  | { readonly name: string; readonly status: 'answered'; readonly cost: LiveCost }
  | { readonly name: string; readonly status: 'failed' };

export interface RunningNow {
  readonly ferrets: number;
  /** The list was cut, so there may be more ferrets running than are counted. */
  readonly atLeastFerrets: boolean;
  /** What the running ferrets cost so far, in USD micros, over those whose cost is known; `null` when none is known. */
  readonly usdMicros: number | null;
  /** Some running ferret has no known cost, or only a floor of one: the figure is "at least". */
  readonly atLeastCost: boolean;
  /** Machines that did not answer. */
  readonly silent: readonly string[];
}

/** Ferrets that have not stopped: starting, working or idle. */
const running = (state: string): boolean => state !== 'stopped';

export function runningNow(reads: readonly CostRead[]): RunningNow {
  let ferrets = 0;
  let atLeastFerrets = false;
  let usd = 0;
  let known = 0;
  let atLeastCost = false;
  const silent: string[] = [];
  for (const read of reads) {
    if (read.status === 'failed') {
      silent.push(read.name);
      continue;
    }
    atLeastFerrets ||= read.cost.coverage.omitted > 0;
    for (const session of read.cost.sessions) {
      if (!running(session.state)) continue;
      ferrets += 1;
      // A cost is known only from a call that was priced: no calls yet, a read that stopped before one, or calls none of which has a
      // price are no figure at all (printing them as ~$0.00 would say the opposite of what is known).
      const kind = session.total === null ? 'none' : figureKind(session.total);
      if (session.total === null || kind === 'none' || kind === 'unpriced') atLeastCost = true;
      else {
        usd += session.total.usdMicros;
        known += 1;
        atLeastCost ||= session.total.unpricedCalls > 0 || session.status === 'partial';
      }
    }
  }
  return { ferrets, atLeastFerrets, usdMicros: known === 0 ? null : usd, atLeastCost, silent };
}

/** What one machine's Insights answer said of its running ferrets: `undefined` when it was not asked or does not know the question. */
export interface RunningReport {
  readonly name: string;
  readonly running: AnalyticsRunning | undefined;
}

/** What the answers of every machine that answered say of the running ferrets, added up. */
export interface RunningCounts {
  /** Machines whose numbers include their running ferrets. */
  readonly counting: number;
  /** Machines that answered without knowing the question: their running ferrets are not in the numbers. */
  readonly plain: readonly string[];
  /** The machines whose numbers include their running ferrets, by name. */
  readonly names: readonly string[];
  readonly running: number;
  readonly counted: number;
  /** Not read yet or read in part: no figure of theirs is in the numbers, and none is shown as 0. */
  readonly notCounted: number;
  /**
   * Counted by the daemon but in no bar of THIS page: the ferret started before the period shown. The daemon's `counted` ignores the
   * period; the rows on the page do not, so "in the numbers" is `counted - outside`. 0 when the page did not say how many of its rows count.
   */
  readonly outside: number;
  /**
   * How many of `outside` are KNOWN to have started before the period: running rows that were listed with a day outside it. What is
   * left over (a ferret that ended between two requests, a list that was cut off) is said without a reason.
   */
  readonly before: number;
  /** Ended a moment ago, not in the index yet: a row stands for each, its figures come with the index. */
  readonly ending: number;
}

/**
 * `inPeriod`: how many running rows of the page have a figure in its bars (the rows of the period shown, not the daemon's count of
 * every running ferret). Omit it where there is no period (the Query page): nothing is then outside.
 */
export function runningCounts(reports: readonly RunningReport[], inPeriod?: number, before = 0): RunningCounts {
  const plain: string[] = [];
  const names: string[] = [];
  let counting = 0;
  let running = 0;
  let counted = 0;
  let notCounted = 0;
  let ending = 0;
  for (const report of reports) {
    if (report.running === undefined) {
      plain.push(report.name);
      continue;
    }
    counting += 1;
    names.push(report.name);
    running += report.running.running;
    counted += report.running.counted;
    notCounted += report.running.partlyRead + report.running.notCounted;
    ending += report.running.ending;
  }
  const outside = inPeriod === undefined ? 0 : Math.max(0, counted - inPeriod);
  return {
    counting,
    plain,
    names,
    running,
    counted,
    notCounted,
    ending,
    outside,
    before: Math.min(outside, before),
  };
}

const ferrets = (count: number): string => `${String(count)} ${count === 1 ? 'ferret' : 'ferrets'}`;

/** "1 ferret just ended, its figures come with the next read." or `null`: the one gap the overview's top sentence does not say. */
export function runningEndingLine(counts: RunningCounts): string | null {
  if (counts.ending === 0) return null;
  return `${ferrets(counts.ending)} just ended, ${counts.ending === 1 ? 'its figures come' : 'their figures come'} with the next read.`;
}

/** "2 running ferrets not counted yet" and "1 just ended, its figures come with the next read": the gaps, or `null` when there is none. */
export function runningGapsLine(counts: RunningCounts): string | null {
  const parts = [
    ...(counts.notCounted > 0
      ? [`${String(counts.notCounted)} running ${counts.notCounted === 1 ? 'ferret' : 'ferrets'} not counted yet`]
      : []),
    ...(counts.ending > 0
      ? [
          `${ferrets(counts.ending)} just ended, ${counts.ending === 1 ? 'its figures come' : 'their figures come'} with the next read`,
        ]
      : []),
  ];
  return parts.length === 0 ? null : `${parts.join(' · ')}.`;
}

/**
 * What the query page says under an answer that asked for the running ferrets: how many are not counted yet. The counts are those of
 * ALL ferrets this machine can read, whatever the question filtered, so under a filter the line says so instead of printing them as if
 * they matched it. `null` when there is nothing to say.
 */
export function runningQueryNote(running: AnalyticsRunning | undefined, filtered: boolean): string | null {
  if (running === undefined) return null;
  const gaps = runningGapsLine(runningCounts([{ name: '', running }]));
  if (gaps === null) return null;
  return filtered ? `${gaps} Counted over all running ferrets, not only those your filter names.` : gaps;
}

/**
 * The one line under "Include running ferrets" on the Query page. It says the ferrets running now are in the answer only when the
 * answer HAS them (`running` present): a machine that refused the question (an older daemon) was asked the old way, and a line that
 * said otherwise would state a scope the numbers do not have. `answered` is `undefined` before any answer.
 */
export function runningScopeLine(
  withRunning: boolean,
  answered:
    | {
        readonly asked: boolean;
        readonly running: AnalyticsRunning | undefined;
        readonly without: readonly string[];
        readonly machines: number;
      }
    | undefined,
): string {
  if (!withRunning) return 'Ended ferrets only.';
  const full = 'Ended ferrets and the ferrets running now. A running ferret’s figures are as of this read, not final.';
  if (answered === undefined || !answered.asked) return full;
  if (answered.running === undefined)
    return answered.machines <= 1
      ? 'This machine cannot count running ferrets yet: ended ferrets only.'
      : `${answered.without.join(', ')} cannot count running ferrets yet: ended ferrets only.`;
  return answered.without.length === 0
    ? full
    : `${full} ${answered.without.join(', ')} cannot count running ferrets yet: ended ferrets only there.`;
}

/**
 * How many characters of the running line fit in two lines on a 360 px phone (measured in a real Chrome: 80 to 87 of this line's own
 * words; a 390 px phone takes 92). The words are chosen so that every state, with the largest numbers, stays under it.
 */
export const LINE_FITS = 80;

/** What the running ferrets cost so far, as a sentence: "At least ~$6.80 so far.", or `null` when there is nothing to say of it. */
const costSentence = (now: RunningNow | undefined): string | null => {
  if (now === undefined || now.ferrets === 0) return null;
  if (now.usdMicros === null) return 'Cost not known yet.';
  return `${now.atLeastCost ? 'At least ' : ''}~${usdText(now.usdMicros)} so far.`;
};

/**
 * ONE sentence with ONE total when the answers counted the running ferrets: "7 ferrets running: 4 in the numbers below,
 * 3 not counted yet. At least ~$6.80 so far." The ferrets of a machine that does not know the question are not in it: they are named
 * and join when they end. Without any counting machine (or none running), the old words: they join the numbers when they end.
 */
export function runningNowLine(now: RunningNow | undefined, asked: number, counts?: RunningCounts): string {
  const silent = now?.silent ?? [];
  const quiet = silent.length === 0 ? '' : ` ${silent.join(', ')} did not answer, so its ferrets are not counted.`;
  if (counts !== undefined && counts.counting > 0 && counts.running > 0) {
    const all = ferrets(counts.running);
    // What is "in the numbers" is what stands in a bar of this page: a ferret that started before the period is counted by the daemon
    // and in no bar, so it is said apart. Short on purpose: the whole line fits in TWO lines on a phone in every state, so a change of
    // state moves nothing under it (docs/insights-refresh.md, "No jumping").
    const inBars = counts.counted - counts.outside;
    const rest = counts.outside - counts.before;
    const every = (n: number): boolean => n === counts.running;
    const parts = [
      ...(inBars === 0
        ? []
        : [
            every(inBars)
              ? `${counts.running === 1 ? '' : counts.running === 2 ? 'both ' : 'all '}in the numbers below`
              : `${String(inBars)} in the numbers below`,
          ]),
      ...(counts.before === 0
        ? []
        : [
            every(counts.before)
              ? `${counts.running === 1 ? '' : counts.running === 2 ? 'both ' : 'all '}started before this period`
              : `${String(counts.before)} started before this period`,
          ]),
      ...(rest === 0 ? [] : [`${String(rest)}${counts.before === 0 ? '' : ' more'} not in the numbers`]),
      ...(counts.notCounted === 0
        ? []
        : [
            every(counts.notCounted)
              ? counts.running === 1
                ? 'not counted yet'
                : 'none counted yet'
              : `${String(counts.notCounted)} not counted yet`,
          ]),
    ];
    const cost = costSentence(now);
    const out = counts.outside + counts.notCounted;
    const outWords = (n: number, words: string): string =>
      `${n === counts.running ? (counts.running === 1 ? '' : counts.running === 2 ? 'both ' : 'all ') : `${String(n)} `}${words}`;
    const inWords =
      inBars === 0 ? null : parts[0] && (every(inBars) ? parts[0] : `${String(inBars)} in the numbers below`);
    // From the most to the least said: the first that, with the cost, fits in two lines of a 360 px phone (LINE_FITS characters).
    // A change of state then moves nothing under the line.
    const sayings: string[] = [
      parts.length === 0
        ? `${all} running.`
        : parts.length === 1
          ? `${all} running, ${parts[0]}.`
          : `${all} running: ${parts.join(', ')}.`,
      ...(parts.length > 2 && out > 0
        ? [
            counts.notCounted === 0 && rest === 0
              ? `${all} running: ${inWords ?? ''}, ${outWords(counts.before, 'started before this period')}.`
              : counts.outside === 0
                ? `${all} running: ${inWords ?? ''}, ${outWords(counts.notCounted, 'not counted yet')}.`
                : `${all} running: ${inWords ?? ''}, ${String(out)} not in them yet.`,
          ]
        : []),
      inBars === 0
        ? `${all} running, none in the numbers below.`
        : `${all} running: ${inWords ?? ''}, ${String(out)} not in them yet.`,
      inBars === 0
        ? `${all} running, none in the numbers.`
        : `${all} running: ${String(inBars)} in the numbers, ${String(out)} not yet.`,
    ];
    const costLength = cost === null ? 0 : cost.length + 1;
    const joined = sayings.find(text => text.length + costLength <= LINE_FITS) ?? sayings[sayings.length - 1] ?? '';
    const apart =
      counts.plain.length === 0 ? '' : ` Not on ${counts.plain.join(', ')}: those join the numbers when they end.`;
    // A machine whose Insights answered but whose cost did not: its ferrets ARE counted above; only its cost so far is missing.
    const noCost = silent.filter(name => counts.names.includes(name));
    const noAnswer = silent.filter(name => !counts.names.includes(name));
    const costMissing = noCost.length === 0 ? '' : ` ${noCost.join(', ')}: its cost so far is not known.`;
    const silentLine =
      noAnswer.length === 0 ? '' : ` ${noAnswer.join(', ')} did not answer, so its ferrets are not counted.`;
    return `${joined}${cost === null ? '' : ` ${cost}`}${apart}${costMissing}${silentLine}`;
  }
  if (now === undefined) return 'Running now: not known.';
  if (silent.length === asked) return 'Running now: not known, no machine answered.';
  if (now.ferrets === 0) return `Running now: ${now.atLeastFerrets ? 'none listed' : 'no ferrets'}.${quiet}`;
  const count = `${now.atLeastFerrets ? 'at least ' : ''}${String(now.ferrets)} ${now.ferrets === 1 ? 'ferret' : 'ferrets'}`;
  const cost =
    now.usdMicros === null
      ? 'cost not known yet'
      : `${now.atLeastCost ? 'at least ' : ''}~${usdText(now.usdMicros)} so far`;
  const one = now.ferrets === 1;
  return `Running now: ${count}, ${cost}. ${one ? 'It joins' : 'They join'} the numbers below when ${one ? 'it ends' : 'they end'}.${quiet}`;
}
