/**
 * THE NUMBER IN A STORED FILE'S NAME, read once for everyone who needs it. A picture or file added to a message box is stored under a name
 * that starts with its number (`picture-2-shot.png`, `file-3-notes.pdf`); the box, the transcript and the voice mode all read it from here.
 * How the number is GIVEN and shown in the box is `app/composer/picture-numbers.ts`.
 */

import { withoutNumberPrefix } from '@ferretry/core-mailbox/contract';

export type NumberKind = 'Picture' | 'File';

/** `picture-2-shot.png` / `file-3-notes.pdf`: the kind, the number, then the name the file came with. */
const NUMBERED_NAME = /^(picture|file)-([1-9]\d{0,2})-(.+)$/u;

/** What a stored name says about its number: `undefined` for a file that was added before numbers, or by another way. */
export function numberOfName(name: string): { readonly kind: NumberKind; readonly number: number } | undefined {
  const found = NUMBERED_NAME.exec(name);
  if (found === null) return undefined;
  return { kind: found[1] === 'picture' ? 'Picture' : 'File', number: Number(found[2]) };
}

/** The name a person knows the file by: the number's prefix taken off. */
export function plainName(name: string): string {
  return withoutNumberPrefix(name);
}

/** The longest a name a person gave may be inside a stored name: the wire takes 255 signs and the longest number prefix (`picture-999-`) is 12. */
const PLAIN_NAME_LIMIT = 240;
const TAIL = 24;
const dropLoneHigh = (text: string): string => (/[\uD800-\uDBFF]$/u.test(text) ? text.slice(0, -1) : text);
const dropLoneLow = (text: string): string => (/^[\uDC00-\uDFFF]/u.test(text) ? text.slice(1) : text);

/**
 * The name a person gave, cut to what a stored name can hold: a name too long loses its MIDDLE (a "~" stands there) and keeps its ending, the
 * extension. Never half of a letter that takes two signs (an emoji). The box stores the file under this name, and voice mode, which sees only
 * the name the person's file came with, uses the same call to know the name the tray will show.
 */
export function fitPlainName(name: string): string {
  if (name.length <= PLAIN_NAME_LIMIT) return name;
  const tail = dropLoneLow(name.slice(-TAIL));
  const head = dropLoneHigh(name.slice(0, PLAIN_NAME_LIMIT - TAIL - 1));
  return `${head}~${tail}`;
}
