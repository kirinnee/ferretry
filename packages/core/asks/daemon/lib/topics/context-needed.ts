import { type ItemDocument, NOT_NEEDED } from '../../../contract/v2/index.ts';

/** The label of the one question that needs no context of its own: the item it stands on has just told what was built. */
const COMMIT_IT = 'Commit it';

/**
 * AN ITEM THAT ASKS SAYS WHAT IT IS ABOUT TO SOMEBODY WHO KNOWS NOTHING OF IT (owner, 2026-12-26: "context should really give the person with NO
 * CLUE what's happening what's happening here"). The sentence for a ferret's item that asks and has no `context`; `undefined` when it may go.
 * A Got it asks nothing, so it may go without. The routes call it for a write a FERRET sends, new or anew: never for the owner, nor for a daemon part
 * that raises through the service. It sees only that context is missing, never that it is poor: that is taught (`fy agenda guide`).
 */
export function contextProblem(item: Pick<ItemDocument, 'type' | 'context' | 'options'>): string | undefined {
  if (item.type === 'got-it' || item.options?.some(option => option.label === COMMIT_IT)) return undefined;
  if (item.context !== undefined && item.context !== NOT_NEEDED) return undefined;
  return 'context is missing: this item asks something, so write 2 to 5 short sentences for somebody who knows nothing of it: what this is, what happened until now, why it comes up now (`fy agenda guide` shows a good one)';
}
