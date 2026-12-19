/**
 * WHAT TO DO ABOUT THE FERRET THAT HOLDS A WORK TASK (Work wiring E6): ONE pure decision, so the pause, the start, the resume and
 * the replacement of a holder can never disagree with each other. Rounds 1 and 2 of the review each found a holder state that one
 * path (start, resume, pause, "still runs") handled and another did not; the dispatcher now only EXECUTES what this says, and keeps
 * no rule of its own about a holder.
 *
 * What a holder can be (its state) and what the task's rounds are (`none`, `running`, `held`) decide ONE action:
 *
 * - `keep`: nothing to do (the holder runs, or there is nothing to pause, or a lead holds it and is only told: D14).
 * - `pause-order`: the rounds of a make or watch task are still in a round: they are asked to stop AT THE END of it, and the
 *   emergency waits (the slot is not free yet).
 * - `pause-stop`: nothing of the task runs but its holder: mark the task paused and stop the holder politely (the slot frees).
 * - `resume`: the paused holder goes on, and so does a held run (`order`: a `start` goes to the one who runs its rounds).
 * - `replace`: a new helper under the next start key.
 * - `hand-to-lead`: ONCE, the task goes back to its lead with the reason, and nothing is started on it again.
 *
 * An end somebody CHOSE (the ferret's own `signal done`, or the owner's stop) is never undone by a new ferret: a chain of paid
 * ferrets on one task would follow. A crash is replaced, at most {@link MAX_REPLACEMENTS} times. A resume that was refused is
 * decided once (the pause clears, then the end's own rule), never repeated every tick.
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
  | { readonly state: 'ended'; readonly end: HolderEnd }
  /** Stopped for an emergency (the task carries the pause mark): `refused` once a resume of it was refused. */
  | { readonly state: 'paused'; readonly refused: false }
  | { readonly state: 'paused'; readonly refused: true; readonly end: HolderEnd };

/** The task's rounds as the one who runs them reports: none are active, one is in a round, or the run is held between rounds. */
export type Rounds = 'none' | 'running' | 'held';

export interface HolderFacts {
  /** `run`: the plan wants the task worked. `pause`: an emergency takes its slot. */
  readonly want: 'run' | 'pause';
  readonly kind: WorkKind;
  readonly holder: HolderState;
  readonly rounds: Rounds;
  /** How many times the task has been handed to a ferret so far. */
  readonly starts: number;
}

/** Why a task goes back to its lead. */
export type HandBack = 'finished' | 'stopped' | 'failed';

export type HolderDecision =
  | { readonly action: 'keep' }
  | { readonly action: 'pause-order' }
  | { readonly action: 'pause-stop' }
  | { readonly action: 'resume'; readonly order: boolean }
  | { readonly action: 'replace'; readonly clearPause: boolean }
  | { readonly action: 'hand-to-lead'; readonly why: HandBack; readonly clearPause: boolean };

/** The kinds of work no single ferret holds: the one who runs its rounds or timer takes the order. */
export const isOrderedKind = (kind: WorkKind): boolean => kind === 'make' || kind === 'watch';

/** Whether the rounds of a task held by this holder are asked to pause: never those of a task a live lead holds (D14). */
export const asksRounds = (holder: HolderState): boolean => !(holder.state === 'live' && holder.lead);

/** What follows an end that is over: the chosen ones go to the lead, a crash is replaced until the cap. */
const afterEnd = (end: HolderEnd, starts: number, clearPause: boolean): HolderDecision => {
  if (end === 'crashed' && starts <= MAX_REPLACEMENTS) return { action: 'replace', clearPause };
  return { action: 'hand-to-lead', why: end === 'crashed' ? 'failed' : end, clearPause };
};

/** The ONE decision about a task's holder. Pure and total: every (holder x rounds x starts) cell has exactly one action. */
export const holderAction = (facts: HolderFacts): HolderDecision => {
  const { want, kind, holder, rounds, starts } = facts;
  if (want === 'pause') {
    if (!asksRounds(holder)) return { action: 'keep' };
    if (isOrderedKind(kind) && rounds === 'running') return { action: 'pause-order' };
    return holder.state === 'live' ? { action: 'pause-stop' } : { action: 'keep' };
  }
  switch (holder.state) {
    case 'live':
      return { action: 'keep' };
    case 'none':
      return afterEnd('crashed', starts, false);
    case 'ended':
      return afterEnd(holder.end, starts, false);
    case 'paused':
      return holder.refused
        ? afterEnd(holder.end, starts, true)
        : { action: 'resume', order: isOrderedKind(kind) && rounds === 'held' };
  }
};
