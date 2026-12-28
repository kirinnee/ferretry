/**
 * THE NUMBER OF A PICTURE OR A FILE IN A MESSAGE BOX ("Picture 2"), and the short mark that names it in the words.
 *
 * A picture or file added to a box gets the next number at once (1, 2, 3). A mark for it, `[Picture 2]`, goes into the words where the
 * caret is ("the button in [Picture 2] is cut"), and the ferret that gets the message sees the SAME number on the file it means: the
 * number is written into the stored file's own name (`picture-2-shot.png`, `file-3-notes.pdf`), so the delivered list that follows the
 * words ("Attached files — open them from these paths") names the path of "Picture 2" itself. Nothing is guessed, no second list is kept,
 * and a number is never lost on the way (a reload, another device, the outbox): it is part of the file.
 *
 * Taking a picture out changes no other number; the next one added is the highest number still there plus one, and an empty box starts
 * again at 1. The marks of a picture that was taken out turn into plain words (`Picture 2 (taken out)`).
 *
 * Pure. The mark's shape is written once, here: the box draws it, reads it back, and the transcript reads the number off a stored name.
 */

import { type NumberKind, numberOfName, plainName } from '../../contract/stored-file-names.ts';

export { type NumberKind, numberOfName, plainName };

/** `Picture 2` — the words that name a numbered file. */
export const labelOf = (kind: NumberKind, number: number): string => `${kind} ${number}`;

/** `[Picture 2]` — what goes into the words. */
export const markOf = (kind: NumberKind, number: number): string => `[${labelOf(kind, number)}]`;

/** The longest name a stored file may have (the wire's own limit). */
const NAME_LIMIT = 255;

/** `prefix` + `name` within the limit: a name too long loses its MIDDLE and keeps its ending (the extension). */
export function fitName(prefix: string, name: string): string {
  if (prefix.length + name.length <= NAME_LIMIT) return prefix + name;
  const tail = name.slice(-24);
  return `${prefix}${name.slice(0, NAME_LIMIT - prefix.length - tail.length - 1)}~${tail}`;
}

/** The kind a file gets: a picture by its type, anything else a file. */
export const kindOfFile = (file: Pick<File, 'type'>): NumberKind =>
  file.type.startsWith('image/') ? 'Picture' : 'File';

/**
 * The files about to be added, each under the next number. `taken` are the names already in the box. A file that already carries a number
 * (one put back by the box itself, or a sent picture downloaded under its stored name) keeps it ONLY while that number is free: two files
 * of one number would make a mark name both. Otherwise it gets the next number under its plain name.
 */
export function numberFiles(files: readonly File[], taken: readonly string[]): readonly File[] {
  const used = new Set(taken.flatMap(name => numberOfName(name)?.number ?? []));
  let last = Math.max(0, ...used);
  return files.map(file => {
    const carried = numberOfName(file.name);
    if (carried !== undefined && !used.has(carried.number)) {
      used.add(carried.number);
      last = Math.max(last, carried.number);
      return file;
    }
    last += 1;
    used.add(last);
    const kind = kindOfFile(file);
    return new File([file], fitName(`${kind.toLowerCase()}-${last}-`, plainName(file.name)), {
      type: file.type,
      lastModified: file.lastModified,
    });
  });
}

/** Every mark `[Picture 2]` / `[File 3]` of a text, with where it stands. */
const MARK = /\[(Picture|File) ([1-9]\d{0,2})\]/gu;

export interface FoundMark {
  readonly kind: NumberKind;
  readonly number: number;
  readonly start: number;
  readonly end: number;
}

export function marksIn(text: string): readonly FoundMark[] {
  return [...text.matchAll(MARK)].map(found => ({
    kind: found[1] as NumberKind,
    number: Number(found[2]),
    start: found.index,
    end: found.index + found[0].length,
  }));
}

/**
 * The text with the marks of ONE file's number turned into plain words (`Picture 2 (taken out)`). Called only where a file is really taken
 * out, never from a look at the list of files: that list is empty for a moment when a chat is opened or a connection changes, and the
 * words must not change then.
 */
export function withoutMarksOf(text: string, kind: NumberKind, number: number): string {
  const label = labelOf(kind, number);
  return text.replace(MARK, (whole, k: string, n: string) => (`${k} ${n}` === label ? `${label} (taken out)` : whole));
}

/**
 * `#2` typed in the words, once it is followed by a space or a punctuation mark, is the mark of number 2 (when a file has that number):
 * `#T12` is a topic and `#2` was no reference. Only a token that ends right before the caret is read, so a number still being typed
 * (`#2` going on to `#23`) is left alone, and a hash inside a word (`issue#2`) is none.
 */
export function markFromHash(
  text: string,
  caret: number,
  present: readonly { readonly kind: NumberKind; readonly number: number }[],
): { readonly text: string; readonly caret: number } | undefined {
  if (caret < 3 || caret > text.length) return undefined;
  const closing = text[caret - 1] as string;
  if (/[\p{L}\p{N}_#[\]]/u.test(closing)) return undefined;
  const before = text.slice(0, caret - 1);
  const found = /(^|[\s(,;:])#([1-9]\d{0,2})$/u.exec(before);
  if (found === null) return undefined;
  const number = Number(found[2]);
  const file = present.find(each => each.number === number);
  if (file === undefined) return undefined;
  const mark = markOf(file.kind, number);
  const start = before.length - (found[2] as string).length - 1;
  const next = `${text.slice(0, start)}${mark}${text.slice(caret - 1)}`;
  return { text: next, caret: start + mark.length + 1 };
}

/** The words with `mark` put in at `caret` (or at the end), with a space kept either side so the mark stays a word of its own. */
export function insertMark(
  text: string,
  start: number,
  end: number,
  mark: string,
): { readonly text: string; readonly caret: number } {
  const left = text.slice(0, start);
  const right = text.slice(end);
  const lead = left === '' || /\s$/u.test(left) ? '' : ' ';
  const tail = right === '' || /^[\s.,;:!?)]/u.test(right) ? '' : ' ';
  const next = `${left}${lead}${mark}${tail}${right}`;
  return { text: next, caret: left.length + lead.length + mark.length };
}
