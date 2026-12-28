/**
 * THE WAKE LINE: the one sentence a woken ferret reads first. It says how long the watch was quiet and what this check
 * saw, so nobody re-reads a hundred "nothing happened" results. Times arrive as a passed-in formatter (the owner's zone
 * is the caller's business); nothing here knows a timezone.
 *
 * It states facts only. It never names a card action: what to do about a wake is the lead's decision.
 */
import type { Instant } from '@ferretry/std';
import type { Decision } from './decide.ts';
import { knownMetricLabel, knownMetricUnit, type Observation } from './observation.ts';
import type { WatchStats } from './stats.ts';

export type TimeFormatter = (at: Instant) => string;

const times = (count: number): string => (count === 1 ? '1 time' : `${count} times`);

/** What this check saw, in a few words: `p99 820 ms`, `exit code 2`, `probe timed out`. */
export const describeObservation = (observation: Observation): string => {
  if (observation.status === 'timeout') return 'probe timed out';
  if (observation.status === 'error') return 'probe failed';
  if (observation.value !== undefined) {
    // Only names the contract owns reach the line; anything else from the probe is just the number.
    const label = knownMetricLabel(observation.label);
    const unit = knownMetricUnit(observation.unit);
    return [label, String(observation.value), unit].filter(Boolean).join(' ');
  }
  if (observation.exitCode !== undefined) return `exit code ${observation.exitCode}`;
  return observation.fingerprint !== undefined ? 'a new reading' : 'a reading';
};

const quietSentence = (stats: WatchStats, format: TimeFormatter): string => {
  if (stats.quietRun === 0 || stats.quietSince === undefined) {
    return stats.checks === 0 ? 'This is the first check.' : 'No quiet checks since the last wake.';
  }
  return `Checked ${times(stats.quietRun)} since ${format(stats.quietSince)}, all quiet until now.`;
};

/**
 * What was seen, then why it counts: `p99 820 ms, over 500`. Where the reason IS what was seen (an exit code), it is said once: `exit code 1`, and
 * `exit code 1 and the text held a watched phrase` when a second rule found something. No comma there: what follows one is all the timer keeps of a finding.
 */
const seenAndWhy = (seen: string, detail: string): string => {
  const reasons = detail.split(', ');
  return reasons.includes(seen) ? [seen, ...reasons.filter(each => each !== seen)].join(' and ') : `${seen}, ${detail}`;
};

/**
 * `stats` is the counter BEFORE this check. Example:
 * "Checked 120 times since 9:02 AM, all quiet until now. This one: p99 820 ms, over 500."
 */
export const wakeLine = (
  stats: WatchStats,
  observation: Observation,
  decision: Decision,
  format: TimeFormatter,
): string => {
  const { code, detail } = decision.reason;
  // A failed probe has nothing to describe beyond its own reason.
  const probeFailed = code === 'probe-error' || code === 'probe-broken';
  const tail = probeFailed ? detail : seenAndWhy(describeObservation(observation), detail);
  return `${quietSentence(stats, format)} This one: ${tail}.`;
};
