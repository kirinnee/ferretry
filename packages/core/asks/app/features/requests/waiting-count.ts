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

/**
 * THE LINE AT THE TOP OF THE PAGE: the number, in a sentence, the same number the menu wears. When every one of them is a Request it says
 * "requests"; with the Agenda off the number also holds questions and asks, and then it says "things" rather than call them what they are not.
 * Nothing waiting: no line (the closing sentence says it).
 */
export function waitingLine(count: number, requests: number): string | null {
  if (count <= 0) return null;
  const noun = count === requests ? 'request' : 'thing';
  return `${String(count)} ${noun}${count === 1 ? '' : 's'} ${count === 1 ? 'waits' : 'wait'} for you.`;
}

/** The last sentence of the page, the same with the Agenda on and off: all of it, or what is left beside the Requests above. */
export const closingSentence = (openRequests: number): string =>
  openRequests === 0 ? 'Nothing is waiting on you.' : 'Nothing else is waiting on you.';
