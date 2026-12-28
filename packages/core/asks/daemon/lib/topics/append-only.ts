/**
 * A TOPIC IS A LIVING REPORT (owner point 119): read whole, written anew, never lines added at the end. A put cannot refuse an append, since a
 * small true fact may well be one; it can say once that a report is not a log. This is the plain test: every old page is still there, in the same
 * order, with its words as they were up to the end, and something was only added after them.
 */
type Tab = { readonly id: string; readonly title?: string; readonly body: string };

export const APPEND_HINT =
  'Only lines were added at the end, nothing was read through and written anew. A topic is one report that is true today: read all pages (`fy topic show <id> --yaml`), merge doubles, make what is settled one line or take it out, put the newest truth first, then `fy topic put` the whole. Said once.';

export function onlyAppended(before: readonly Tab[], after: readonly Tab[]): boolean {
  if (before.length === 0 || after.length < before.length) return false;
  let grown = after.length > before.length;
  for (const [index, old] of before.entries()) {
    const now = after[index];
    if (now === undefined || now.id !== old.id || now.title !== old.title) return false;
    if (!now.body.startsWith(old.body)) return false;
    if (now.body.length > old.body.length) grown = true;
  }
  // Pages added in the middle are a reorder, not an append.
  return grown;
}
