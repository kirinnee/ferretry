/**
 * AN AGENDA ANSWERED ON ITS ROW (the Inbox's in-place answer for the objects E7a added): the two actions whose answer needs no
 * words of the owner's. `got-it` is answered "Got it"; a `choice` is answered with the option its writer recommended, which the
 * row calls "Use default". A form, or a choice that names no recommendation, opens its own page. So does every choice the Board raises
 * ({@link opensFirst}: a plan, how a topic runs): a row shows its title only, and one tap there would be a yes to words nobody read. An
 * item whose page is a to-do or a form is opened too, never answered here: a "Got it" on a to-do would count its steps as done. While
 * topics are switched off so is an item with a page of a topic: that page is hidden, and only the item itself says so.
 *
 * A tap answers THE ROUND THE BUTTON SHOWED, never whatever the round is at tap time. So the row is drawn from one read of the
 * agenda ({@link readShown}: its etag, its action type and, for a choice, the option "Use default" stands for), and the tap
 * ({@link replyToAgenda}) reads the agenda again and REFUSES, sending nothing, when it no longer says what was shown. The etag
 * sent is the one of the draw, never one read in the tap: the daemon then also refuses a round rewritten between the two reads.
 * The reply goes through the one answer route Asks owns (`POST /v1/agendas/:id/answer`, exactly once).
 */

import { z } from 'zod';
import type { AskRow } from '../../contract/index.ts';
import { type AgendaCall, agendaCall, requestIdHeaders } from './agenda-call.ts';
import { AGENDA_ANSWER, AGENDA_ONE } from './agenda-wire.ts';
import { actsOnAnswer } from './answer-acts.ts';
import { isHeldChange } from './held-change.ts';

/** What a row's answer button stood for when it was drawn. */
export type ShownRound =
  | { readonly type: 'got-it'; readonly etag: string }
  | { readonly type: 'choice'; readonly etag: string; readonly recommended: string }
  /** An item that is read and answered on its own page only (a to-do, a form, a kind of page this app does not know, or one that hides a part). */
  | { readonly type: 'page'; readonly etag: string };

/** The words the owner is given when the round is no longer the one the button showed. */
export const ROUND_CHANGED = 'This changed. Open it to answer.';

const CurrentSchema = z.object({
  etag: z.string(),
  action: z.object({ type: z.string(), recommended: z.string().optional() }),
  request: z.looseObject({ match: z.looseObject({ yes: z.string() }).optional() }).optional(),
  page: z.looseObject({ type: z.string(), tabs: z.array(z.unknown()).optional() }).optional(),
});

/** The kinds of item page a row may answer in one tap; every other kind is opened. A round with no page is an older agenda. */
const ANSWERED_ON_A_ROW: ReadonlySet<string> = new Set(['choice', 'got-it']);

/** Whether a tab shows a page of a topic (`fromTopic`), read loosely as the item's own page reads it. */
const isTopicTab = (tab: unknown): boolean =>
  typeof (tab as { readonly fromTopic?: unknown } | null | undefined)?.fromTopic === 'string';

/** The round an agenda is at now, as a button would stand for it; `undefined` when it needs its own page (a form, no default, a default that needs a typed word). */
const roundOf = async (client: AgendaCall, id: string, topicsOff: boolean): Promise<ShownRound | undefined> => {
  const { etag, action, request, page } = CurrentSchema.parse(await agendaCall(client, AGENDA_ONE, { params: { id } }));
  if (page !== undefined && !ANSWERED_ON_A_ROW.has(page.type)) return { type: 'page', etag };
  if (topicsOff && page?.tabs?.some(isTopicTab) === true) return { type: 'page', etag };
  if (action.type === 'got-it') return { type: 'got-it', etag };
  if (action.recommended !== undefined && action.recommended === request?.match?.yes) return undefined;
  return action.type === 'choice' && action.recommended !== undefined
    ? { type: 'choice', etag, recommended: action.recommended }
    : undefined;
};

/** Reads the round an agenda row's button is drawn for. A read that fails or a round with no one-tap answer draws no button. */
export const readShown = (client: AgendaCall, id: string, topicsOff = false): Promise<ShownRound | undefined> =>
  roundOf(client, id, topicsOff).catch(() => undefined);

/**
 * The word on a row whose round is read on its own page before it is answered, whatever it recommends: **Review** for a choice the Board
 * raised, **Open** for an item that is answered on its page only (a to-do, a form, a hidden page of a topic).
 */
export const opensFirst = (row: AskRow, shown: ShownRound | undefined): 'Review' | 'Open' | undefined => {
  if (row.waiting !== 'owner') return undefined;
  if (shown?.type === 'page') return 'Open';
  return row.raiser === 'board' && shown?.type === 'choice' ? 'Review' : undefined;
};

/** The words of the button an agenda row offers for the round it showed, or `undefined` when it needs its own page. */
export const agendaInPlace = (row: AskRow, shown: ShownRound | undefined): { readonly label: string } | undefined =>
  row.type === 'agenda' &&
  row.state === 'open' &&
  row.waiting === 'owner' &&
  shown !== undefined &&
  shown.type !== 'page' &&
  actsOnAnswer(row) &&
  !isHeldChange(row) &&
  opensFirst(row, shown) === undefined
    ? { label: shown.type === 'got-it' ? 'Got it' : 'Use default' }
    : undefined;

const sameRound = (shown: Exclude<ShownRound, { type: 'page' }>, now: ShownRound | undefined): boolean => {
  if (now === undefined || shown.etag !== now.etag) return false;
  return shown.type === 'got-it'
    ? now.type === 'got-it'
    : now.type === 'choice' && now.recommended === shown.recommended;
};

/**
 * Replies to the round the row SHOWED (none: the row has no such round any more, so nothing is sent). Reads the agenda once more and, when it no longer says what was shown (another round,
 * another default, another etag), throws {@link ROUND_CHANGED} having sent nothing. Rejects with the machine's words otherwise.
 */
export const replyToAgenda = async (
  client: AgendaCall,
  id: string,
  shown: ShownRound | undefined,
  topicsOff = false,
): Promise<void> => {
  if (shown === undefined || shown.type === 'page') throw new Error(ROUND_CHANGED);
  const now = await roundOf(client, id, topicsOff);
  if (!sameRound(shown, now)) throw new Error(ROUND_CHANGED);
  const reply =
    shown.type === 'got-it' ? { type: 'got-it' as const } : { type: 'choice' as const, choice: shown.recommended };
  await agendaCall(client, AGENDA_ANSWER, {
    params: { id },
    body: { etag: shown.etag, reply },
    headers: requestIdHeaders(),
  });
};
