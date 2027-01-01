/**
 * ONE QUESTION FOR ONE PLAN. The yes to a plan or a design stands on the open item of its ferret that names the task (`hung/statements.ts`). An item that names no
 * task while such a yes stands alone may be about that very plan, and the owner would read two questions for one thing: its ferret is told.
 */
import type { ItemCreate } from '../../../contract/v2/index.ts';

/** Whether an item says which task it is about: in its links, in a tab, or as `&F12` in its words. */
export const namesTask = (item: ItemCreate['item']): boolean =>
  /"tasks":\["|"from-work":|"fromWork":|&[BFIC]\d/u.test(JSON.stringify(item));

export const loneSentence = ({ kind, thing }: { readonly kind: string; readonly thing: string }): string =>
  `The ${kind === 'spec' ? 'plan' : kind} of &${thing} has no yes yet and stands on no item of yours. If this item is about it, name the task and the yes stands here: links: {tasks: [${thing}]}`;
