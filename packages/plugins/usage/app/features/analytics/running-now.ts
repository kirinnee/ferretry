/**
 * "RUNNING NOW" over the Insights numbers. Insights counts only ferrets that ENDED, so the ones still running are one honest line on
 * top, from `GET /v1/usage/cost` (the same figures Context prices), and they join the numbers below when they end.
 *
 * Pure and total. A figure that is not known is said, never shown as 0: a running ferret whose transcript has not been read has no
 * cost yet, a list that was cut may hold more running ferrets than it names, and a machine that did not answer is named.
 */
import { figureKind, type LiveCost } from '../../../contract/index.ts';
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

/**
 * "Running now: 5 ferrets, ~$12.40 so far. They join the numbers below when they end." No line at all where no machine answered: a line
 * that says only "not known" is noise above the numbers a person came for.
 */
export function runningNowLine(now: RunningNow, asked: number): string | undefined {
  if (now.silent.length === asked) return undefined;
  const quiet =
    now.silent.length === 0 ? '' : ` ${now.silent.join(', ')} did not answer, so its ferrets are not counted.`;
  if (now.ferrets === 0) return `Running now: ${now.atLeastFerrets ? 'none listed' : 'no ferrets'}.${quiet}`;
  const count = `${now.atLeastFerrets ? 'at least ' : ''}${String(now.ferrets)} ${now.ferrets === 1 ? 'ferret' : 'ferrets'}`;
  const cost =
    now.usdMicros === null
      ? 'cost not known yet'
      : `${now.atLeastCost ? 'at least ' : ''}~${usdText(now.usdMicros)} so far`;
  return `Running now: ${count}, ${cost}. ${now.ferrets === 1 ? 'It joins' : 'They join'} the numbers below when ${now.ferrets === 1 ? 'it ends' : 'they end'}.${quiet}`;
}
