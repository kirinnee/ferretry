/**
 * THE FIXED RULES, one at a time. Each answers `hit` (something happened), `pass` (clearly nothing) or `doubt` (the
 * observation lacks what the rule needs: no exit code, no number, no text, no fingerprint). Doubt is never read as
 * "fine": the chain wakes on it unless a confident filter says otherwise.
 */
import type { Observation } from './observation.ts';
import { matchesWithin } from './regex-safety.ts';
import type { Previous } from './stats.ts';
import type { WatchRule } from './spec.ts';

export type RuleVerdict =
  | { readonly kind: 'hit'; readonly detail: string }
  | { readonly kind: 'pass' }
  | { readonly kind: 'doubt' };

const PASS: RuleVerdict = { kind: 'pass' };
const DOUBT: RuleVerdict = { kind: 'doubt' };
const hit = (detail: string): RuleVerdict => ({ kind: 'hit', detail });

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
    case 'regex': {
      if (observation.text === undefined) return DOUBT;
      const found = matchesWithin(rule.pattern, observation.text);
      // A pattern that could not be run, or gave up, proves nothing either way.
      if (found === undefined) return DOUBT;
      // A clipped reading only settles a match: the missing tail may hold what the pattern wants, or lack what it needs.
      if (found && rule.on === 'match') return hit('the text matched a rule');
      if (observation.truncated === true) return rule.on === 'absent' && found ? PASS : DOUBT;
      if (rule.on === 'match') return PASS;
      return found ? PASS : hit('the text did not match a rule');
    }
    case 'changed': {
      if (observation.fingerprint === undefined) return DOUBT;
      // The first good check has nothing to differ from: it sets the baseline rather than waking.
      if (previous.lastFingerprint === undefined) return PASS;
      return observation.fingerprint === previous.lastFingerprint ? PASS : hit('changed since the last check');
    }
  }
};

/** The first hit in rule order, else `doubt` if any rule doubted, else `pass`. No rules at all is `doubt`. */
export const evaluateRules = (
  rules: readonly WatchRule[],
  observation: Observation,
  previous: Previous,
): RuleVerdict => {
  if (rules.length === 0) return DOUBT;
  let doubted = false;
  for (const rule of rules) {
    const verdict = evaluateRule(rule, observation, previous);
    if (verdict.kind === 'hit') return verdict;
    if (verdict.kind === 'doubt') doubted = true;
  }
  return doubted ? DOUBT : PASS;
};
