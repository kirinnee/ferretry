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
  readonly running: number;
  readonly counted: number;
  /** Not read yet or read in part: no figure of theirs is in the numbers, and none is shown as 0. */
  readonly notCounted: number;
  /** Ended a moment ago, not in the index yet: a row stands for each, its figures come with the index. */
  readonly ending: number;
}

export function runningCounts(reports: readonly RunningReport[]): RunningCounts {
  const plain: string[] = [];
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
    running += report.running.running;
    counted += report.running.counted;
    notCounted += report.running.partlyRead + report.running.notCounted;
    ending += report.running.ending;
  }
  return { counting, plain, running, counted, notCounted, ending };
}

const ferrets = (count: number): string => `${String(count)} ${count === 1 ? 'ferret' : 'ferrets'}`;

/** "2 running ferrets not counted yet" and "1 just ended, its figures come with the index": the gaps, or `null` when there is none. */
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

/** "Running now: 5 ferrets, ~$12.40 so far. They are in the numbers below, striped." */
export function runningNowLine(now: RunningNow, asked: number, counts?: RunningCounts): string {
  if (now.silent.length === asked) return 'Running now: not known, no machine answered.';
  const quiet =
    now.silent.length === 0 ? '' : ` ${now.silent.join(', ')} did not answer, so its ferrets are not counted.`;
  if (now.ferrets === 0) return `Running now: ${now.atLeastFerrets ? 'none listed' : 'no ferrets'}.${quiet}`;
  const count = `${now.atLeastFerrets ? 'at least ' : ''}${String(now.ferrets)} ${now.ferrets === 1 ? 'ferret' : 'ferrets'}`;
  const cost =
    now.usdMicros === null
      ? 'cost not known yet'
      : `${now.atLeastCost ? 'at least ' : ''}~${usdText(now.usdMicros)} so far`;
  const one = now.ferrets === 1;
  const when = `${one ? 'It joins' : 'They join'} the numbers below when ${one ? 'it ends' : 'they end'}.`;
  const fate =
    counts === undefined || counts.counting === 0
      ? when
      : counts.plain.length === 0
        ? `${one ? 'It is' : 'They are'} in the numbers below, striped.`
        : `${one ? 'It is' : 'They are'} in the numbers below, striped, except those on ${counts.plain.join(', ')}: they join when they end.`;
  return `Running now: ${count}, ${cost}. ${fate}${quiet}`;
}
