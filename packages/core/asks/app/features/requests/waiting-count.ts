/**
 * THE ONE COUNT OF WHAT WAITS ON THE OWNER, for the number on the Inbox of a machine whose Agenda is off.
 *
 * - Agenda ON (or not known to be off yet): the Requests alone. The entry is not in the menu then; the Agenda's own number counts them and its items.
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
