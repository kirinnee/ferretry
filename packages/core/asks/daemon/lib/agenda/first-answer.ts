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
