/**
 * Spend cap first: a revive starts a ferret on a login, and a login that is past its budget trigger starts nothing new
 * (docs/budgets.md: "no resume, Warden revive, auto-resume"). The Warden asks before it starts anything, so the refusal
 * carries the budget's own reason instead of a later, vaguer one from the resume.
 *
 * Pure: no IO, no clock, no globals.
 */

import { runtimeNamed } from './auto-move.ts';
import type { PackFleetFacts } from './foreign-pack.ts';

/**
 * Why `login` (the name a ferret records, a runtime's name or wrapper) may not start anything new: its budget's level is not
 * `ok`, in the words the budget uses; `undefined` when it may. A login the facts do not list, or with no budget, holds nothing:
 * the resume's own guard still refuses what the budget forbids.
 */
export function spendHeldReason(facts: PackFleetFacts, login: string): string | undefined {
  const runtime = facts.runtimes.find(candidate => runtimeNamed(candidate, login));
  if (runtime === undefined) return undefined;
  const budget = facts.credentials.find(credential => credential.id === runtime.credential.id)?.budget;
  if (budget === undefined || budget.level === 'ok') return undefined;
  const period = (['weekly', 'daily'] as const)
    .map(name => ({ name, view: budget[name] }))
    .find(entry => entry.view !== undefined && entry.view.level === budget.level);
  const resets = period?.view?.resetsAt;
  return `its login ${runtime.credential.id} is over its ${period?.name ?? 'spend'} budget${resets === undefined ? '' : `, which resets at ${resets}`}`;
}
