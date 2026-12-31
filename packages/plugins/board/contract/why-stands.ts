/**
 * WHY A TASK STANDS, as one plugin tells it to another inside the program (docs/board.md "Why a task stands"). Nothing of it is on the
 * wire: a page reads the line of the card.
 */

import type { Asleep } from './awake.ts';

/** What a task waits for, or who is on it. A task with one of these is not stuck. */
export type StandsWhy =
  | 'has-it'
  | 'project-full'
  | 'computer-full'
  | 'other-task'
  | 'test'
  | 'answer'
  | 'owner'
  | 'date'
  | 'world'
  | 'on-purpose'
  | 'lead-told'
  | 'busy';

export interface StandsFor {
  readonly why: StandsWhy;
  /** The one plain line its card says, with no id in it. */
  readonly line: string;
}

/** One lead was told about one task. */
export interface LeadTold {
  readonly task: string;
  /** The ferret that was told. */
  readonly to: string;
  readonly at: string;
  /** That lead lives and still has its time to answer: so long nobody else is told. */
  readonly hasTime?: true;
}

/** The lead of one ferret was told that this ferret rests or hangs. */
export interface FerretTold {
  readonly ferret: string;
  readonly at: string;
}

/** What else a teller names with what it told: leads that were told of a ferret, and the times in which nobody looked. */
export interface LooksTaken {
  readonly ferrets?: readonly FerretTold[];
  readonly asleep?: readonly Asleep[];
}
