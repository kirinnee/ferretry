/**
 * A result card writes what the ferret said as "<name> says: <words>" (the Board's `resultWords`). That part is the point of the card: it holds
 * what the owner must know before pressing, so every place that draws it keeps it OPEN. One reading, for every place that draws it.
 * The name is what a ferret's name may be (`FerretNameSchema`: letters, digits, spaces, . - and _, up to 64): the Board writes it as it is stored.
 */
export const ferretSaysOf = (context: string): { readonly name: string; readonly words: string } | undefined => {
  const match = /^([A-Za-z0-9][A-Za-z0-9 ._-]{0,63}) says:(?:\s+([\s\S]*))?$/u.exec(context.trim());
  const words = match?.[2]?.trim() ?? '';
  return match === null || words === '' ? undefined : { name: (match[1] ?? '').trim(), words };
};
