/**
 * A result card writes what the ferret said as "<name> says: <words>" (the Board's `resultWords`). That part is the point of the card: it holds
 * what the owner must know before pressing, so every place that draws it keeps it OPEN. One reading, for every place that draws it.
 */
export const ferretSaysOf = (context: string): { readonly name: string; readonly words: string } | undefined => {
  const match = /^([^\s:]+(?: [^\s:]+){0,2}) says:(?:\s+([\s\S]*))?$/u.exec(context.trim());
  const words = match?.[2]?.trim() ?? '';
  return match === null || words === '' ? undefined : { name: (match[1] ?? '').trim(), words };
};
