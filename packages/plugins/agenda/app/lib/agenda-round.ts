/**
 * THE ROUND OF AN AGENDA OBJECT, as the Agenda page reads and answers it (E3' fix 2). An ask of kind `agenda` is one of Asks' E7a
 * objects, whoever raised it (a ferret through `fy topic agenda`, or the board's spec and autonomy questions): it carries its
 * own words, a thread of rounds and a current action, so the generic Done / Skip row cannot answer it. It is read from
 * `GET /v1/agendas/:id` and answered with `POST /v1/agendas/:id/answer` under the etag that read returned (a round rewritten
 * since refuses the reply instead of taking it). Nothing here is spec-specific.
 */

import type { AgendaRead } from '@ferretry/core-asks/contract/v2';
import { agendaCall, type AgendaCall, requestIdHeaders } from './agenda-call.ts';
import { AGENDA_ANSWER, AGENDA_ONE } from './agenda-wire.ts';

/** What the page draws of one agenda: the words and the current round's action. */
export type AgendaRound = Pick<AgendaRead, 'id' | 'etag' | 'state' | 'action' | 'request'> & {
  readonly answering?: true | undefined;
  readonly agenda: Pick<AgendaRead['agenda'], 'premise' | 'context' | 'whereWeAre' | 'links' | 'rounds'>;
};

/** Whether a read body is the shape the page draws (it never draws a body it could not read whole). */
const isRound = (value: unknown): value is AgendaRound => {
  const body = value as Partial<AgendaRound> | null;
  return (
    typeof body === 'object' &&
    body !== null &&
    typeof body.etag === 'string' &&
    typeof body.action === 'object' &&
    body.action !== null &&
    typeof body.agenda === 'object' &&
    body.agenda !== null &&
    Array.isArray(body.agenda.rounds)
  );
};

export const readAgendaRound = async (client: AgendaCall, id: string): Promise<AgendaRound | undefined> => {
  const body = await agendaCall(client, AGENDA_ONE, { params: { id } });
  return isRound(body) ? body : undefined;
};

/** What the owner says to the current round: a pick, `got-it`, `later` (the daemon sets the return time), or a filled form. */
export type AgendaRoundReply =
  | { readonly type: 'got-it' }
  | { readonly type: 'later'; readonly until?: string }
  /** `match`: the word the owner typed to confirm a risky yes ({@link roundMatch}); sent once, never kept as an answer. */
  | { readonly type: 'choice'; readonly choice: string; readonly match?: string }
  | { readonly type: 'form'; readonly values: Readonly<Record<string, string | readonly string[]>> };

/** A RISKY YES: the option of the current choice that counts only with its word typed in full, or nothing. The machine refuses it without. */
export const roundMatch = (
  round: Pick<AgendaRound, 'action' | 'request'>,
): { readonly yes: string; readonly text: string } | undefined => {
  const match = round.request?.match;
  if (match === undefined || round.action.type !== 'choice') return undefined;
  return round.action.options.some(option => option.id === match.yes) ? match : undefined;
};

/** The owner's reply to the current round; sent once under one request id per press. */
export const answerAgendaRound = async (
  client: AgendaCall,
  round: Pick<AgendaRound, 'id' | 'etag'>,
  reply: AgendaRoundReply,
  /** The files that go with the answer (their ids); never with a Later. */
  attachmentIds: readonly string[] = [],
): Promise<void> => {
  await agendaCall(client, AGENDA_ANSWER, {
    params: { id: round.id },
    body: { etag: round.etag, reply, ...(attachmentIds.length === 0 ? {} : { attachmentIds }) },
    headers: requestIdHeaders(),
  });
};
