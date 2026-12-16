/**
 * THE WAKE LINE: the one sentence a woken ferret reads first. It says how long the watch was quiet and what this check
 * saw, so nobody re-reads a hundred "nothing happened" results. Times arrive as a passed-in formatter (the owner's zone
 * is the caller's business); nothing here knows a timezone.
 *
 * It states facts only. It never names a card action: what to do about a wake is the lead's decision.
 */
import type { Instant } from '@ferretry/std';
import type { Decision } from './decide.ts';
import type { Observation } from './observation.ts';
import type { WatchStats } from './stats.ts';

export type TimeFormatter = (at: Instant) => string;

/**
 * A reading's label and unit come from outside the daemon, so a word that reads as an instruction about a card is not
 * repeated: the wake line states facts and never names a card action.
 */
const CARD_ACTION = /(card|close|reopen|create|merge|park|drop|prove|supersede|assign|escalate)/iu;
const safeToken = (token: string, fallback: string): string => (CARD_ACTION.test(token) ? fallback : token);

const times = (count: number): string => (count === 1 ? '1 time' : `${count} times`);

/** What this check saw, in a few words: `p99 820 ms`, `exit code 2`, `probe timed out`. */
export const describeObservation = (observation: Observation): string => {
  if (observation.status === 'timeout') return 'probe timed out';
  if (observation.status === 'error') return 'probe failed';
  if (observation.value !== undefined) {
    const label = observation.label === undefined ? undefined : safeToken(observation.label, 'value');
    const unit = observation.unit === undefined ? undefined : safeToken(observation.unit, '');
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
  const tail = probeFailed ? detail : `${describeObservation(observation)}, ${detail}`;
  return `${quietSentence(stats, format)} This one: ${tail}.`;
};
