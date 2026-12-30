/**
 * THE ROUND OF AN AGENDA OBJECT, as the Agenda page reads and answers it (E3' fix 2). An ask of kind `agenda` is one of Asks' E7a
 * objects, whoever raised it (a ferret through `fy topic agenda`, or the board's spec and autonomy questions): it carries its
 * own words, a thread of rounds and a current action, so the generic Done / Skip row cannot answer it. It is read from
 * `GET /v1/agendas/:id` and answered (through the outbox, `ask-answers.ts`) with `POST /v1/agendas/:id/answer` under the etag that read returned (a round rewritten
 * since refuses the reply instead of taking it). Nothing here is spec-specific.
 */

import type { AgendaRead } from '@ferretry/core-asks/contract/v2';
import { agendaCall, type AgendaCall } from './agenda-call.ts';
import { AGENDA_ONE } from './agenda-wire.ts';

/** What the page draws of one agenda: the words and the current round's action. */
export type AgendaRound = Pick<
  AgendaRead,
  | 'id'
  | 'etag'
  | 'state'
  | 'action'
  | 'request'
  | 'closedAs'
  | 'hung'
  | 'requests'
  | 'on'
  | 'rests'
  | 'wordsWith'
  | 'joinedInto'
  | 'joinedHere'
  | 'beside'
> & {
  readonly answering?: true | undefined;
  readonly agenda: Pick<AgendaRead['agenda'], 'premise' | 'context' | 'whereWeAre' | 'links' | 'rounds'>;
};

/** Whether a read body is the shape the page draws (it never draws a body it could not read whole). */
export const isRound = (value: unknown): value is AgendaRound => {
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

/** The rounds read last on each machine, the newest last: what a press that names no round (Not needed) was about. */
const LAST = new WeakMap<object, Map<string, AgendaRound>>();
const LAST_HELD = 20;

export const readAgendaRound = async (client: AgendaCall, id: string): Promise<AgendaRound | undefined> => {
  const body = await agendaCall(client, AGENDA_ONE, { params: { id } });
  if (!isRound(body)) return undefined;
  const last = LAST.get(client) ?? new Map<string, AgendaRound>();
  last.delete(id);
  last.set(id, body);
  for (const old of [...last.keys()].slice(0, -LAST_HELD)) last.delete(old);
  LAST.set(client, last);
  return body;
};

/** The round of this item as it was read last, if it was. */
export const lastRoundOf = (client: object, id: string): AgendaRound | undefined => LAST.get(client)?.get(id);

/** What the owner says to the current round: a pick (`text`: the words that go with it, at most 2,048 characters), `got-it`, `later` (the daemon sets the return time), or a filled form. */
export type AgendaRoundReply =
  | { readonly type: 'got-it'; readonly text?: string }
  /** The owner's own words instead of a press ({@link takesWords}). */
  | { readonly type: 'words'; readonly text: string }
  | { readonly type: 'later'; readonly until?: string }
  /** `match`: the word the owner typed to confirm a risky yes ({@link roundMatch}); sent once, never kept as an answer. */
  | { readonly type: 'choice'; readonly choice: string; readonly match?: string; readonly text?: string }
  /** `text`: the words beside the fields; `fromBefore`: the fields an earlier round filled in and he did not touch now. */
  | {
      readonly type: 'form';
      readonly values: Readonly<Record<string, string | readonly string[]>>;
      readonly text?: string;
      readonly fromBefore?: readonly string[];
    };

/**
 * Whether typed words ANSWER this item: one a ferret raised for itself, open now. A part of the machine (a plan, a sign-in, a Request)
 * needs its button: words typed there go to the ferret as a message, and the page says so.
 */
export const takesWords = (
  raisedBy: string | undefined,
  round: Pick<AgendaRound, 'state' | 'answering' | 'request'>,
): boolean => raisedBy === 'agent' && round.request === undefined && round.state === 'open' && round.answering !== true;

/** Whether typed words go along with this very answer: the part of the program that asks says so of each (`wordsWith`); an older computer says it of none. */
export const goesWithWords = (round: Pick<AgendaRound, 'wordsWith' | 'request'>, reply: AgendaRoundReply): boolean =>
  round.request === undefined && reply.type === 'choice' && round.wordsWith?.includes(reply.choice) === true;

/** A RISKY YES: the option of the current choice that counts only with its word typed in full, or nothing. The machine refuses it without. */
export const roundMatch = (
  round: Pick<AgendaRound, 'action' | 'request'>,
): { readonly yes: string; readonly text: string } | undefined => {
  const match = round.request?.match;
  if (match === undefined || round.action.type !== 'choice') return undefined;
  return round.action.options.some(option => option.id === match.yes) ? match : undefined;
};
