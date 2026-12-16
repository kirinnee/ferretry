/**
 * THE FILTER CHAIN (work-model "Watch"). Per check: fixed rules first; then the decision API; then the cheap model;
 * and WHEN IN DOUBT, WAKE. Waking a ferret for nothing costs a little; sleeping through the thing the watch exists to
 * catch costs the whole watch, so every uncertain path ends in `wake`.
 *
 * The answer is `quiet` or `wake` plus a reason. A watch only notifies: no reason ever names a card action.
 */
import type { Observation, Verdict } from './observation.ts';
import { MIN_CONFIDENCE } from './observation.ts';
import { evaluateRules } from './rules.ts';
import type { WatchSpec } from './spec.ts';
import type { Previous } from './stats.ts';

/** A probe that fails this many times in a row is broken, not unlucky. */
export const DEFAULT_BROKEN_AFTER = 3;

export type ReasonCode =
  | 'rule-hit'
  | 'rules-pass'
  | 'api-quiet'
  | 'api-wake'
  | 'model-quiet'
  | 'model-wake'
  | 'probe-error'
  | 'probe-broken'
  | 'doubt';

export interface Decision {
  readonly outcome: 'quiet' | 'wake';
  readonly reason: { readonly code: ReasonCode; readonly detail: string };
}

const wake = (code: ReasonCode, detail: string): Decision => ({ outcome: 'wake', reason: { code, detail } });
const quiet = (code: ReasonCode, detail: string): Decision => ({ outcome: 'quiet', reason: { code, detail } });

const confident = (verdict: Verdict | undefined): verdict is Verdict =>
  verdict !== undefined && verdict.confidence >= MIN_CONFIDENCE;

/**
 * Judges one observation. `previous` is the state BEFORE this check; `apiVerdict` and `modelVerdict` are passed only
 * when the watch asked for them (see {@link decideWatch}) and are used only if they are confident.
 */
export const decide = (
  observation: Observation,
  previous: Previous,
  rules: WatchSpec['rules'],
  apiVerdict?: Verdict,
  modelVerdict?: Verdict,
  brokenAfter: number = DEFAULT_BROKEN_AFTER,
): Decision => {
  if (observation.status !== 'ok') {
    const failures = previous.failuresInARow + 1;
    const what = observation.status === 'timeout' ? 'timed out' : 'failed';
    return failures >= brokenAfter
      ? wake('probe-broken', `probe broken: ${what}, ${failures} failures in a row`)
      : wake('probe-error', `probe ${what}`);
  }

  const ruled = evaluateRules(rules, observation, previous);
  if (ruled.kind === 'hit') return wake('rule-hit', ruled.detail);
  if (ruled.kind === 'pass') return quiet('rules-pass', 'every rule passed');

  if (confident(apiVerdict)) {
    return apiVerdict.verdict === 'wake'
      ? wake('api-wake', 'the decision API says wake')
      : quiet('api-quiet', 'the decision API says quiet');
  }
  if (confident(modelVerdict)) {
    return modelVerdict.verdict === 'wake'
      ? wake('model-wake', 'the model filter says wake')
      : quiet('model-quiet', 'the model filter says quiet');
  }
  return wake('doubt', 'no rule or filter could say it was quiet');
};

/** {@link decide} for a spec: a verdict the watch did not switch on is ignored, so a stray one cannot silence it. */
export const decideWatch = (
  watch: WatchSpec,
  observation: Observation,
  previous: Previous,
  apiVerdict?: Verdict,
  modelVerdict?: Verdict,
  brokenAfter: number = DEFAULT_BROKEN_AFTER,
): Decision =>
  decide(
    observation,
    previous,
    watch.rules,
    watch.decisionApi ? apiVerdict : undefined,
    watch.modelFilter ? modelVerdict : undefined,
    brokenAfter,
  );
