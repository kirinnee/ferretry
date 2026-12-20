/**
 * WHAT TO DO ABOUT THE FERRET THAT HOLDS A WORK TASK (Work wiring E6): ONE pure decision, so the start and the replacement of a holder can
 * never disagree with each other. The dispatcher only EXECUTES what this says, and keeps no rule of its own about a holder.
 *
 * It reads the holder and `work.starts`, and NOTHING about the task's rounds. What a holder can be (its state) decides ONE action:
 *
 * - `keep`: nothing to do (the holder runs).
 * - `replace`: a new helper under the next start key (it starts its own rounds).
 * - `hand-to-lead`: ONCE, the task goes back to its lead with the reason (parked, nobody holds it), and nothing is started on it again.
 *
 * An end somebody CHOSE (the ferret's own `signal done`, or the owner's stop) is never undone by a new ferret: a chain of paid ferrets
 * on one task would follow. A crash is replaced, at most {@link MAX_REPLACEMENTS} times.
 */
import type { WorkKind } from '../../../contract/index.ts';

/** The most times one task's helper is replaced after a crash; past it the task goes to its lead. */
export const MAX_REPLACEMENTS = 3;

/** Why a holder ended: its own `signal done`, the owner's stop (both CHOSEN), or a crash / failure / death (nobody's choice). */
export type HolderEnd = 'finished' | 'stopped' | 'crashed';

export type HolderState =
  /** The task has no holder. */
  | { readonly state: 'none' }
  /** A live ferret; `lead` when it is the topic's lead (its session is never stopped for one task). */
  | { readonly state: 'live'; readonly lead: boolean }
  | { readonly state: 'ended'; readonly end: HolderEnd };

export interface HolderFacts {
  readonly holder: HolderState;
  /** How many times the task has been handed to a ferret so far. */
  readonly starts: number;
}

/** Why a task goes back to its lead. */
export type HandBack = 'finished' | 'stopped' | 'failed';

export type HolderDecision =
  | { readonly action: 'keep' }
  | { readonly action: 'replace' }
  | { readonly action: 'hand-to-lead'; readonly why: HandBack };

/** The kinds of work no single ferret holds: the one who runs its rounds or timer takes the order. */
export const isOrderedKind = (kind: WorkKind): boolean => kind === 'make' || kind === 'watch';

/** What follows an end that is over: a chosen one goes to the lead, a crash is replaced until the cap. */
const afterEnd = (end: HolderEnd, starts: number): HolderDecision => {
  if (end === 'crashed' && starts <= MAX_REPLACEMENTS) return { action: 'replace' };
  return { action: 'hand-to-lead', why: end === 'crashed' ? 'failed' : end };
};

/** The ONE decision about a task's holder. Pure and total: every (holder x starts) cell has exactly one action. */
export const holderAction = ({ holder, starts }: HolderFacts): HolderDecision => {
  switch (holder.state) {
    case 'live':
      return { action: 'keep' };
    case 'none':
      return afterEnd('crashed', starts);
    case 'ended':
      return afterEnd(holder.end, starts);
  }
};
