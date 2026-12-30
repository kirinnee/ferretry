/**
 * ONE QUESTION FOR ONE DEED. A Request (a push, a setting, a command to allow) can stand on the item of the ferret that waits for it (`from-request`). A new item
 * raised while such a yes stands on none may be about that very deed, and the owner would be asked twice: it goes back to its ferret, once for each Request. The
 * program joins nothing by itself: only the ferret knows whether both are about the same thing, and a wrong join would hide a question.
 */
import type { ItemCreate } from '../../../contract/v2/index.ts';

export interface LoneRequest {
  readonly ref: string;
  readonly title: string;
}

/** Whether an item shows a Request already, or its ferret said why it is another thing (`--new --reason`). */
export const saysWhichRequest = ({ item, newItem }: ItemCreate): boolean =>
  newItem !== undefined || /"(?:from-request|fromRequest)":/u.test(JSON.stringify(item));

/** Above this a title is cut: it is only there to be known again. */
const TITLE = 80;

export const loneRequestSentence = ([first, ...more]: readonly LoneRequest[]): string | undefined => {
  if (first === undefined) return undefined;
  const title = first.title.length > TITLE ? `${first.title.slice(0, TITLE - 1)}…` : first.title;
  const others =
    more.length === 0 ? '' : `, and so ${more.length === 1 ? 'does' : 'do'} ${more.map(each => each.ref).join(', ')}`;
  return `Your request ${first.ref} ("${title}") waits for the owner's yes and stands on no item of yours${others}. Is this item about it? Then show it here, so that the owner is asked once: tabs: [{id: yes, from-request: ${first.ref}}]. Else send the same item once more and it goes through`;
};
