import type { AgendaRead } from './topics.ts';

/**
 * WHAT WAITS ON THE OWNER ON AN AGENDA OBJECT (a yes to a plan, a result to read), whole, for the core's own views while no plugin draws
 * them (`GET /v1/questions`, the owner's alone). A ferret's other asks are on its board (`GET /v1/ferrets/:ferretId/agenda`), which
 * holds none of these.
 */
export interface OpenQuestion {
  /** When it was asked. */
  readonly at: string;
  readonly read: AgendaRead;
  /** What to do about it, for one that is not answered here (a login that ended, a prompt on the phone): the words of the notice it stands for. */
  readonly howTo?: string;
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

/** The most questions one answer holds. */
export const OPEN_QUESTIONS_LIMIT = 100;
