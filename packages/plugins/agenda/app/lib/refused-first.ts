/** The rows with those whose last answer the machine did not take FIRST, newest refusal on top; the rest in the order they had. */

import type { AskRow } from '../../contract/index.ts';

export const refusedFirst = (
  rows: readonly AskRow[],
  refusals: readonly { readonly itemId?: string }[],
): readonly AskRow[] => {
  const at = new Map(refusals.map((each, index) => [each.itemId, index]));
  const refused = rows.filter(row => at.has(row.id));
  if (refused.length === 0) return rows;
  return [...refused.sort((a, b) => (at.get(b.id) ?? 0) - (at.get(a.id) ?? 0)), ...rows.filter(row => !at.has(row.id))];
};
