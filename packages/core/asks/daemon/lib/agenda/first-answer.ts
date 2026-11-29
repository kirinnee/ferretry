import type { AgendaId, AgendaItem } from '../protocol/agenda.ts';

/**
 * THE FIRST ANSWER TO AN ASK WINS. While an item rests on the owner's answer (the ferret has not replied: `parked`
 * `replied` with the `ownerAnswer` kept), a second answer to it — the same ask open in two tabs, a lost response sent
 * again — would be written over the first, so it is refused with the sentence the losing tab shows. The ask is answerable
 * again as soon as the ferret hands it back (its reply ends the park), a failed delivery reopens it, or the ferret
 * replaces the ask (a new `askVersion` clears the answer): a deliberate re-answer is never refused here.
 *
 * Pure: `undefined` when the answer may be taken.
 */
export const firstAnswerRefusal = (
  id: AgendaId,
  item: Pick<AgendaItem, 'ownerAnswer' | 'parked'>,
): string | undefined =>
  item.ownerAnswer !== undefined && item.parked?.reason === 'replied'
    ? `${id} is already answered: your answer is with the ferret, so nothing was sent; it can be answered again once the ferret replies`
    : undefined;
