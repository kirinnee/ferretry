/** The reference a card puts in front of its own title ("^A3 · Tal needs a secret"): it is not part of the words, so the name is looked for after it. */
const REFERENCE_FIRST = /^\^[A-Za-z]+\d+\s*·\s*/u;

/** Whether a title already begins with the ferret's name as a whole word ("Tal needs a code"): the name is then not said a second time under it. */
export function beginsWithName(title: string, name: string): boolean {
  const head = title.trimStart().replace(REFERENCE_FIRST, '').toLowerCase();
  const own = name.trim().toLowerCase();
  if (own === '' || !head.startsWith(own)) return false;
  const after = head.charAt(own.length);
  return after === '' || !/[\p{L}\p{N}]/u.test(after);
}
