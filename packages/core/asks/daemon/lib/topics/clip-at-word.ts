import { clipText } from '../../../contract/v2/text.ts';

/** `text` cut at a word so that the cut and `tail` fit in `max` UTF-16 units (one word longer than the room is cut where it stands). */
export function clipAtWord(text: string, max: number, tail: string): string {
  const head = clipText(text, Math.max(0, max - tail.length));
  const midWord = text.length > head.length && !/\s/u.test(text.charAt(head.length));
  const space = head.search(/\s\S*$/u);
  const cut = midWord && space > 0 ? head.slice(0, space) : head;
  return `${cut.trimEnd()}${tail}`;
}
