/**
 * ONE QUESTION FOR ONE DEED. A Request (a push, a setting, a command to allow) can stand on the item of the ferret that waits for it (`from-request`). A new item
 * raised while such a yes stands on none may be about that very deed, and the owner would be asked twice: it goes back to its ferret, once for each Request. The
 * program joins nothing by itself: only the ferret knows whether both are about the same thing, and a wrong join would hide a question.
 * The other way round, an item first and then the Request, nothing can go back: what was asked for is told beside its answer ({@link besideItemSentence}).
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

const cut = (title: string): string => (title.length > TITLE ? `${title.slice(0, TITLE - 1)}…` : title);

export const loneRequestSentence = ([first, ...more]: readonly LoneRequest[]): string | undefined => {
  if (first === undefined) return undefined;
  const title = cut(first.title);
  const others =
    more.length === 0 ? '' : `, and so ${more.length === 1 ? 'does' : 'do'} ${more.map(each => each.ref).join(', ')}`;
  return `Your request ${first.ref} ("${title}") waits for the owner's yes and stands on no item of yours${others}. Is this item about it? Then show it here, so that the owner is asked once: tabs: [{id: yes, from-request: ${first.ref}}]. Else send the same item once more and it goes through`;
};

/**
 * What a ferret is told that just asked for something while an item of its own waits for the owner. `request` is the number of what it asked; a held setting has
 * none yet: several are asked together a little later, and `waiting` is refused until then.
 */
export const besideItemSentence = (
  [first, ...more]: readonly LoneRequest[],
  request: string | undefined,
): string | undefined => {
  if (first === undefined) return undefined;
  const others =
    more.length === 0 ? '' : ` (so ${more.length === 1 ? 'does' : 'do'} ${more.map(each => each.ref).join(', ')})`;
  const early = request === undefined ? ', in two minutes: the request is made by then' : '';
  return `Your item ${first.ref} ("${cut(first.title)}") waits for the owner too${others}. Is it about this? Then show the request there, so that the owner is asked once${early}: fy agenda show ${first.ref} --yaml > f, add {id: yes, from-request: ${request ?? 'waiting'}} to its tabs, fy agenda put ${first.ref} --file f. Another thing? Then leave it.`;
};
