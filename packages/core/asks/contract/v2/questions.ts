import type { AgendaRead } from './topics.ts';

/**
 * WHAT WAITS ON THE OWNER ON AN AGENDA OBJECT (a yes to a plan, a result to read), whole, for the core's own views while no plugin draws
 * them (`GET /v1/questions`, the owner's; a ferret reads {@link FerretQuestions}: only the title and the task of what was asked about its own tasks). A ferret's other asks are on its board (`GET /v1/ferrets/:ferretId/agenda`), which
 * holds none of these.
 */
export interface OpenQuestion {
  /** When it was asked. */
  readonly at: string;
  readonly read: AgendaRead;
  /** What to do about it, for one that is not answered here (a login that ended, a prompt on the phone): the words of the notice it stands for. */
  readonly howTo?: string;
  /**
   * Set where the text a yes is for is NOT in this read: the owner's yes to a design, whose item holds only the list of its pages. Worked out by the daemon from who raised it
   * and under which key, never stored: an item written before it has it too. The card then offers no yes and says where the text is read.
   */
  readonly textElsewhere?: true;
}

export interface OpenQuestions {
  /** Newest first. */
  readonly questions: readonly OpenQuestion[];
  /** More wait than one answer holds: the older ones are not here. */
  readonly more: boolean;
}

/** An open item a plugin raised in which the owner DECIDES about a task (a plan to approve, work nobody else has seen), never one that only wants to be read. */
export interface OwnerDecision {
  /** The ferret of the task, in whose chat the question stands while no plugin draws it; absent when it cannot be told. */
  readonly ferret?: string;
}

/**
 * What a FERRET gets of the owner's questions about ITS OWN tasks: the title and the tasks, nothing else. No premise, no round, no answer,
 * no prompt and no config value of what the question shows: only that the owner was asked, so that the ferret asks nothing twice.
 */
export interface FerretQuestion {
  readonly id: string;
  readonly title: string;
  readonly tasks: readonly string[];
}

export interface FerretQuestions {
  readonly questions: readonly FerretQuestion[];
  readonly more: boolean;
}

/** The most questions one answer holds. */
export const OPEN_QUESTIONS_LIMIT = 100;
