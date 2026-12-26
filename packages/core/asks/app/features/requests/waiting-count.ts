/**
 * THE ONE COUNT OF WHAT WAITS ON THE OWNER, for the page and for the number on its menu entry (they cannot differ, because both call this).
 *
 * - Agenda ON: the Requests alone. Everything else is the Agenda's, and its own number counts it; one thing is in one number, never two.
 * - Agenda OFF: the Requests, and the questions and the asks (plans and the rest) that wait for him on this machine. An ask that is itself one of
 *   the Requests is counted once, as a Request. Not counted: what asks nothing (a notice that is no Request), what rests on its ferret, Later,
 *   an ended Request, a twin whose Request stands in the list (the list already leaves it out).
 */
export interface WaitingParts {
  /** The open Requests, each once (`requests-rows.ts`). */
  readonly requests: readonly { readonly id: string }[];
  /** The asks of the ferrets' boards that wait on him. */
  readonly asks: readonly { readonly id: string }[];
  /** The open questions. */
  readonly questions: number;
  /** The Agenda plugin is on for this machine. */
  readonly agendaOn: boolean;
}

export function waitingCount({ requests, asks, questions, agendaOn }: WaitingParts): number {
  if (agendaOn) return requests.length;
  const requestIds = new Set(requests.map(row => row.id));
  return requests.length + asks.filter(ask => !requestIds.has(ask.id)).length + questions;
}
