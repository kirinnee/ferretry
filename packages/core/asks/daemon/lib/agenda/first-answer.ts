import type { AgendaId, AgendaItem } from '../protocol/agenda.ts';
import { ownAnswerIsWithFerret } from '../protocol/agenda-task-asks.ts';

/**
 * THE FIRST ANSWER TO AN ASK WINS. While the owner's answer to an item's own ask is with the ferret (`ownAnswerIsWithFerret`:
 * the item rests on it, or a separate TASK ask keeps it in Needs you while the answer stands), a second answer to it — the
 * same ask open in two tabs, a lost response sent again — would be written over the first, so it is refused with the
 * sentence the losing tab shows. The ask is answerable again as soon as the ferret speaks (its reply), a failed delivery
 * reopens it, or the ferret replaces the ask (a new `askVersion` clears the answer): a deliberate re-answer is never
 * refused here.
 *
 * Pure: `undefined` when the answer may be taken.
 */
export const firstAnswerRefusal = (id: AgendaId, item: AgendaItem): string | undefined =>
  ownAnswerIsWithFerret(item)
    ? `${id} is already answered: your answer is with the ferret, so nothing was sent; it can be answered again once the ferret replies`
    : undefined;

/**
 * WHEN AN ANSWER IS TAKEN, IN ONE ORDER. "The ferret has spoken since the answer" compares instants, so an answer is
 * never stamped at or before anything already said on the item: a ferret reply that landed in the same millisecond (or a
 * skewed clock) would otherwise read as coming after the answer, reopen the ask, and let a duplicate of the earlier
 * answer overwrite this one. The instant of the answer, or one millisecond after the latest word on the item.
 */
export const answerTime = (item: Pick<AgendaItem, 'conversation'>, at: string): string => {
  const latest = Math.max(-Infinity, ...(item.conversation ?? []).map(entry => Date.parse(entry.at)));
  return Date.parse(at) > latest ? at : new Date(latest + 1).toISOString();
};

/**
 * Whether the owner's answer still waits for the ferret exactly as it was given, so a failed delivery of it may reopen
 * the item: it rests on that very answer (`replied`, waiting on the ferret), or — beside an open TASK ask, which keeps
 * the item in Needs you instead of resting it — it stands with the ferret (`ownAnswerIsWithFerret`).
 */
export const answerAwaitsDelivery = (item: AgendaItem): boolean =>
  item.parked?.reason === 'replied'
    ? item.resting?.sub === 'waiting-on-ferret' && item.resting.at === item.ownerAnswer?.at
    : ownAnswerIsWithFerret(item);
