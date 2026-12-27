/** Whether a title already begins with the ferret's name as a whole word ("Tal needs a code"): the name is then not said a second time under it. */
export function beginsWithName(title: string, name: string): boolean {
  const head = title.trimStart().toLowerCase();
  const own = name.trim().toLowerCase();
  if (own === '' || !head.startsWith(own)) return false;
  const after = head.charAt(own.length);
  return after === '' || !/[\p{L}\p{N}]/u.test(after);
}
