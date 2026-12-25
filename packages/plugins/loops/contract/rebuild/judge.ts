/**
 * THE JUDGE OF A BUILD: a program over facts, all about ONE commit. No reviewer's "ready" lifts a need and no "blocked" counts
 * without a finding: only what is open, what the checks said, which goals are shown and who came back.
 */
import type { BreakerReason, BreakerTrip } from '../round/breaker.ts';
import { BREAKER_MESSAGES, OWNER_CHOICES } from '../round/breaker.ts';
import type { RebuildSettings } from './settings.ts';

export interface BuildFacts {
  readonly sha: string;
  /** The open needs, this round's and the earlier ones' that are not gone. */
  readonly openNeeds: number;
  /** Every check the plan (or the project) asks for, with its result on `sha`; `missing`: it did not run on this commit. */
  readonly checks: readonly { readonly name: string; readonly result: 'pass' | 'fail' | 'missing' }[];
  readonly goals: readonly { readonly id: string; readonly shown: boolean }[];
  /** Review seats that have not come back. */
  readonly waiting: readonly string[];
}

export type BuildVerdict = { readonly pass: true } | { readonly pass: false; readonly reasons: readonly string[] };

export const judgeBuild = (facts: BuildFacts): BuildVerdict => {
  const named = (result: 'fail' | 'missing'): string =>
    facts.checks
      .filter(check => check.result === result)
      .map(check => check.name)
      .join(', ');
  const hidden = facts.goals.filter(goal => !goal.shown).map(goal => goal.id);
  const reasons = [
    ...(facts.openNeeds > 0 ? [`${String(facts.openNeeds)} open need(s)`] : []),
    ...(named('fail') === '' ? [] : [`checks failed: ${named('fail')}`]),
    ...(named('missing') === '' ? [] : [`checks have not run on this build: ${named('missing')}`]),
    ...(facts.goals.length === 0 ? ['no goal to show'] : []),
    ...(hidden.length === 0 ? [] : [`goals not shown: ${hidden.join(', ')}`]),
    ...(facts.waiting.length === 0 ? [] : [`reviews not back: ${facts.waiting.join(', ')}`]),
  ];
  return reasons.length === 0 ? { pass: true } : { pass: false, reasons };
};

/** Two rounds in which somebody never came back say that something is broken, not that the work is wrong. */
export const UNFINISHED_LIMIT = 2;

/** What always acts at once, whatever the checks think: rounds used up, unfinished rounds, the deadline. Money is the money door's. */
export const evaluateLimits = (input: {
  readonly settings: Pick<RebuildSettings, 'rounds'>;
  readonly failed: number;
  readonly unfinished: number;
  readonly deadlineMs?: number | undefined;
  readonly nowMs: number;
}): BreakerTrip | null => {
  const reasons: BreakerReason[] = [
    ...(input.deadlineMs !== undefined && input.nowMs >= input.deadlineMs ? (['deadline-passed'] as const) : []),
    ...(input.failed >= input.settings.rounds ? (['round-cap'] as const) : []),
    ...(input.unfinished >= UNFINISHED_LIMIT ? (['missed-rounds'] as const) : []),
  ];
  const [reason] = reasons;
  return reason === undefined
    ? null
    : { reason, reasons, message: BREAKER_MESSAGES[reason], choices: [...OWNER_CHOICES] };
};

/** The checkpointer, then the redesign check: from the `thinkAfter`th failed round on, after every failed one. */
export const thinksNow = (settings: Pick<RebuildSettings, 'thinkAfter'>, failed: number): boolean =>
  failed >= settings.thinkAfter;
