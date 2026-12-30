/**
 * ONE QUESTION FOR ONE PLAN. The yes to a plan or a design stands on the open item of its ferret that names the task (`hung/statements.ts`). An item that names no
 * task while such a yes stands alone may be about that very plan, and the owner would read two questions for one thing: it goes back to its ferret once.
 */
import type { ItemCreate } from '../../../contract/v2/index.ts';

/** Whether an item says which task it is about: in its links, in a tab, or as `&F12` in its words. */
export const namesTask = (item: ItemCreate['item']): boolean =>
  /"tasks":\["|"from-work":|"fromWork":|&[BFIC]\d/u.test(JSON.stringify(item));

export const loneSentence = ({ kind, thing }: { readonly kind: string; readonly thing: string }): string =>
  `The ${kind === 'spec' ? 'plan' : kind} of &${thing} waits for the owner's yes and stands on no item of yours. Is this item about it? Then name the task, and the yes stands on this item: links: {tasks: [${thing}]}. Else send the same item once more and it goes through`;
