/**
 * THE NUMBER IN A STORED FILE'S NAME, read once for everyone who needs it. A picture or file added to a message box is stored under a name
 * that starts with its number (`picture-2-shot.png`, `file-3-notes.pdf`); the box, the transcript and the voice mode all read it from here.
 * How the number is GIVEN and shown in the box is `app/composer/picture-numbers.ts`.
 */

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
  return NUMBERED_NAME.exec(name)?.[3] ?? name;
}
