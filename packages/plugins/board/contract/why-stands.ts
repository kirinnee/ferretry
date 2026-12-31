/**
 * WHY A TASK STANDS, as one plugin tells it to another inside the program (docs/board.md "Why a task stands"). Nothing of it is on the
 * wire: a page reads the line of the card.
 */

/** What a task waits for, or who is on it. A task with one of these is not stuck. */
export type StandsWhy =
  | 'project-full'
  | 'computer-full'
  | 'other-task'
  | 'test'
  | 'answer'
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
  readonly at: string;
  /** Silent for as long as the teller names it, not only for the time the task may rest. */
  readonly whileItLives?: true;
}
