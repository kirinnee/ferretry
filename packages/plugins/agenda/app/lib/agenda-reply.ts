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
 * ({@link shownReply}) answers under THAT etag, read again by nobody: every rewrite moves the etag, so the daemon refuses a round that
 * is no longer the one shown. The reply goes through the answer outbox (`ask-answers.ts`), so the row is gone in the frame of the tap.
 */

import { z } from 'zod';
import type { AskRow } from '../../contract/index.ts';
import { type AgendaCall, agendaCall } from './agenda-call.ts';
import { type AgendaRoundReply, isRound } from './agenda-round.ts';
import type { RoundAsRead } from './told-reply.ts';
import { AGENDA_ONE } from './agenda-wire.ts';
import { actsOnAnswer } from './answer-acts.ts';
import { isHeldChange } from './held-change.ts';

/** What a row's answer button stood for when it was drawn. */
export type ShownRound =
  | { readonly type: 'got-it'; readonly etag: string; readonly read?: RoundAsRead }
  | {
      readonly type: 'choice';
      readonly etag: string;
      readonly recommended: string;
      /** A Request's own part: the word of a risky yes goes with the press. */
      readonly request?: RoundAsRead['request'];
    }
  /** An item that is read and answered on its own page only (a to-do, a form, a kind of page this app does not know, or one that hides a part). */
  | { readonly type: 'page'; readonly etag: string };

/** The words the owner is given when the round is no longer the one the button showed. */
export const ROUND_CHANGED = 'This changed. Open it to answer.';

const CurrentSchema = z.object({
  etag: z.string(),
  action: z.object({ type: z.string(), recommended: z.string().optional() }),
  request: z.looseObject({ match: z.looseObject({ yes: z.string(), text: z.string() }).optional() }).optional(),
  page: z.looseObject({ type: z.string(), tabs: z.array(z.unknown()).optional() }).optional(),
});

/** The kinds of item page a row may answer in one tap; every other kind is opened. A round with no page is an older agenda. */
const ANSWERED_ON_A_ROW: ReadonlySet<string> = new Set(['choice', 'got-it']);

/** Whether a tab shows a page of a topic (`fromTopic`), read loosely as the item's own page reads it. */
const isTopicTab = (tab: unknown): boolean =>
  typeof (tab as { readonly fromTopic?: unknown } | null | undefined)?.fromTopic === 'string';

/** The round an agenda is at now, as a button would stand for it; `undefined` when it needs its own page (a form, no default). */
const roundOf = async (client: AgendaCall, id: string, topicsOff: boolean): Promise<ShownRound | undefined> => {
  const body = await agendaCall(client, AGENDA_ONE, { params: { id } });
  const { etag, action, request, page } = CurrentSchema.parse(body);
  if (page !== undefined && !ANSWERED_ON_A_ROW.has(page.type)) return { type: 'page', etag };
  if (topicsOff && page?.tabs?.some(isTopicTab) === true) return { type: 'page', etag };
  if (action.type === 'got-it') return { type: 'got-it', etag, ...(isRound(body) ? { read: body } : {}) };
  return action.type === 'choice' && action.recommended !== undefined
    ? { type: 'choice', etag, recommended: action.recommended, ...(request === undefined ? {} : { request }) }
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

/** The reply a row's button stands for, under the etag of the round it was drawn for; nothing when the item is answered on its page only. */
export const shownReply = (
  shown: ShownRound | undefined,
): { readonly round: RoundAsRead; readonly reply: AgendaRoundReply } | undefined => {
  if (shown === undefined || shown.type === 'page') return undefined;
  return {
    round:
      shown.type === 'got-it'
        ? (shown.read ?? { etag: shown.etag })
        : { etag: shown.etag, ...(shown.request === undefined ? {} : { request: shown.request }) },
    reply: shown.type === 'got-it' ? { type: 'got-it' } : { type: 'choice', choice: shown.recommended },
  };
};
