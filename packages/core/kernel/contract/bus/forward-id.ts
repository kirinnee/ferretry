/** A raw exchange id plus one trusted crossing name. The raw request/stream ranges remain intact. */
export const FORWARD_NAME_MAX_CHARS = 64;
const NAME = /^[A-Za-z0-9_.:-]+$/u;
export const validForwardName = (name: string): boolean => name.length <= FORWARD_NAME_MAX_CHARS && NAME.test(name);
export const prefixed = (name: string, id: string): string => `${name}/${id}`;

/** Split only the trusted crossing name; the raw id may contain any character, including slashes. */
export function splitId(id: string): { readonly name: string; readonly id: string } | undefined {
  const at = id.indexOf('/');
  if (at <= 0 || at === id.length - 1) return undefined;
  return { name: id.slice(0, at), id: id.slice(at + 1) };
}
