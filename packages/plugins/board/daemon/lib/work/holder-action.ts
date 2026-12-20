/**
 * WHAT TO DO ABOUT THE FERRET THAT HOLDS A WORK TASK (Work wiring E6): ONE pure decision, so the pause, the start, the resume and
 * the replacement of a holder can never disagree with each other. Rounds 1 to 3 of the review each found a holder state that one
 * path handled and another did not; the dispatcher now only EXECUTES what this says, and keeps no rule of its own about a holder.
 *
 * It reads the holder and `work.starts`, and NOTHING about the task's rounds. That is the point of round 3: the board never keeps a
 * Loops run held across a holder change (the run is stopped once its round ends, see dispatch.ts), so no cell here can depend on a
 * run that outlives its holder.
 *
 * What a holder can be (its state) decides ONE action:
 *
 * - `keep`: nothing to do (the holder runs, or there is nothing to pause, or a lead holds it and is only told: D14).
 * - `pause-stop`: an emergency takes the slot: mark the task paused and stop the holder politely (the slot frees).
 * - `resume`: the paused holder goes on, only because the PLAN assigned the task a slot (a make task's rounds start again with a fresh
 *   run: an ordinary `start`, taken only for a run the scheduler itself ended; an explicit stop of the rounds parks the task instead).
 * - `replace`: a new helper under the next start key (it starts its own rounds).
 * - `hand-to-lead`: ONCE, the task goes back to its lead with the reason (parked, nobody holds it), and nothing is started on it again.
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
  /**
   * A resume of it was refused. `scheduler` is a stop that was the scheduler's OWN pause (the pause mark was set just before it): a
   * stop is not a choice of the ferret or of the owner when the board made it, so it reads as neither.
   */
  | { readonly state: 'paused'; readonly refused: true; readonly end: HolderEnd | 'scheduler' };

export interface HolderFacts {
  /** `run`: the plan wants the task worked. `pause`: an emergency takes its slot. */
  readonly want: 'run' | 'pause';
  readonly holder: HolderState;
  /** How many times the task has been handed to a ferret so far. */
  readonly starts: number;
}

/** Why a task goes back to its lead. */
export type HandBack = 'finished' | 'stopped' | 'paused' | 'failed' | 'rounds-stopped';

export type HolderDecision =
  | { readonly action: 'keep' }
  | { readonly action: 'pause-stop' }
  | { readonly action: 'resume' }
  | { readonly action: 'replace'; readonly clearPause: boolean }
  | { readonly action: 'hand-to-lead'; readonly why: HandBack; readonly clearPause: boolean };

/** The kinds of work no single ferret holds: the one who runs its rounds or timer takes the order. */
export const isOrderedKind = (kind: WorkKind): boolean => kind === 'make' || kind === 'watch';

/** Whether the rounds of a task held by this holder are asked to pause: never those of a task a live lead holds (D14). */
export const asksRounds = (holder: HolderState): boolean => !(holder.state === 'live' && holder.lead);

/** What follows an end that is over: the chosen ones (and the scheduler's own stop that could not be resumed) go to the lead, a crash is replaced until the cap. */
const afterEnd = (end: HolderEnd | 'scheduler', starts: number, clearPause: boolean): HolderDecision => {
  if (end === 'crashed' && starts <= MAX_REPLACEMENTS) return { action: 'replace', clearPause };
  if (end === 'scheduler') return { action: 'hand-to-lead', why: 'paused', clearPause };
  return { action: 'hand-to-lead', why: end === 'crashed' ? 'failed' : end, clearPause };
};

/** The ONE decision about a task's holder. Pure and total: every (holder x starts) cell has exactly one action. */
export const holderAction = (facts: HolderFacts): HolderDecision => {
  const { want, holder, starts } = facts;
  if (want === 'pause') return holder.state === 'live' && !holder.lead ? { action: 'pause-stop' } : { action: 'keep' };
  switch (holder.state) {
    case 'live':
      return { action: 'keep' };
    case 'none':
      return afterEnd('crashed', starts, false);
    case 'ended':
      return afterEnd(holder.end, starts, false);
    case 'paused':
      return holder.refused ? afterEnd(holder.end, starts, true) : { action: 'resume' };
  }
};
