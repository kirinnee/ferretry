/**
 * THE FIXED RULES, one at a time. Each answers `hit` (something happened), `pass` (clearly nothing) or `doubt` (the
 * observation lacks what the rule needs: no exit code, no number, no text, no fingerprint). Doubt is never read as
 * "fine": the chain wakes on it unless a confident filter says otherwise.
 */
import type { Observation } from './observation.ts';
import type { Previous } from './stats.ts';
import type { WatchRule } from './spec.ts';

export type RuleVerdict =
  | { readonly kind: 'hit'; readonly detail: string }
  | { readonly kind: 'pass' }
  | { readonly kind: 'doubt' };

const PASS: RuleVerdict = { kind: 'pass' };
const DOUBT: RuleVerdict = { kind: 'doubt' };
/** What a rule for a changed answer says: the one finding that is new each time. */
export const CHANGED = 'changed since the last check';
const hit = (detail: string): RuleVerdict => ({ kind: 'hit', detail });

/**
 * Exact substring; with `ignoreCase` both sides are UPPER-cased first. No pattern, no backtracking, no clock.
 *
 * Why upper, not lower: a clipped reading is settled by "a phrase found in the kept text is in the whole text too", which
 * needs `fold(kept)` to be a prefix of `fold(whole)`. Lowercasing breaks that: Greek capital sigma lowercases to final
 * \u03C2 at a word end and to \u03C3 mid-word, so a cut right after a sigma makes it "final" in the kept text only. Upper-casing
 * has no context rule (only fixed per-character mappings), so the prefix property holds. It also lets \u03C2, \u03C3 and
 * \u03A3 match each other, which is what ignoreCase should mean.
 */
const includes = (text: string, phrase: string, ignoreCase: boolean): boolean =>
  ignoreCase ? text.toUpperCase().includes(phrase.toUpperCase()) : text.includes(phrase);

export const evaluateRule = (rule: WatchRule, observation: Observation, previous: Previous): RuleVerdict => {
  switch (rule.kind) {
    case 'exit-nonzero': {
      if (observation.exitCode === undefined) return DOUBT;
      return observation.exitCode === 0 ? PASS : hit(`exit code ${observation.exitCode}`);
    }
    case 'threshold': {
      const value = observation.value;
      if (value === undefined) return DOUBT;
      const past = rule.op === 'above' ? value > rule.limit : value < rule.limit;
      return past ? hit(`${rule.op === 'above' ? 'over' : 'under'} ${rule.limit}`) : PASS;
    }
    case 'contains':
    case 'not-contains': {
      if (observation.text === undefined) return DOUBT;
      const found = includes(observation.text, rule.text, rule.ignoreCase);
      if (rule.kind === 'contains' && found) return hit('the text held a watched phrase');
      // A clipped reading settles a phrase that was FOUND, whichever rule it is: a literal substring of the kept text is
      // in the whole text too, and no missing tail can take it out (`contains` hit above; `not-contains` a pass below).
      // Only a phrase NOT found is doubt: the missing tail may hold it, so it can be neither called absent nor present.
      if (!found && observation.truncated === true) return DOUBT;
      if (rule.kind === 'contains') return PASS;
      return found ? PASS : hit('the text lacked a watched phrase');
    }
    case 'changed': {
      if (observation.fingerprint === undefined) return DOUBT;
      // The first good check has nothing to differ from: it sets the baseline rather than waking.
      if (previous.lastFingerprint === undefined) return PASS;
      return observation.fingerprint === previous.lastFingerprint ? PASS : hit(CHANGED);
    }
  }
};

/** Every hit, in rule order and each word once (the lead hears that the second limit is passed too), else `doubt` if any rule doubted, else `pass`. No rules at all is `doubt`. */
export const evaluateRules = (
  rules: readonly WatchRule[],
  observation: Observation,
  previous: Previous,
): RuleVerdict => {
  if (rules.length === 0) return DOUBT;
  let doubted = false;
  const hits = new Set<string>();
  for (const rule of rules) {
    const verdict = evaluateRule(rule, observation, previous);
    if (verdict.kind === 'hit') hits.add(verdict.detail);
    if (verdict.kind === 'doubt') doubted = true;
  }
  if (hits.size > 0) return hit([...hits].join(', '));
  return doubted ? DOUBT : PASS;
};
