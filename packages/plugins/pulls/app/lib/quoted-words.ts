/**
 * THE WORDS OF A PRESSED QUOTE. A quote of a change stands in a message as its reference (`%pull:octo/demo#7:src/a.ts:10-12`) over the quoted
 * lines. The reference holds numbers only, and a newer push can put other words on those lines: so a press also takes the words that stand
 * under it, and the page says so when the lines it leads to hold none of them. Kept in memory only, never in an address: they are GitHub's words.
 */
import type { PullThing } from './thing.ts';

/** How far up from the pressed reference its paragraph is looked for. */
const MAX_UP = 6;
/** So much of a quote is read and compared. */
const MAX_CHARS = 8_000;
/** The presses remembered. */
const MAX_PLACES = 50;

/** The text of an element with a line end where the eye sees one. */
const linesOf = (element: Element): string => {
  let text = '';
  const walk = (node: Node): void => {
    if (text.length > MAX_CHARS) return;
    if (node.nodeType === Node.TEXT_NODE) text += node.textContent ?? '';
    else if (node.nodeName === 'BR') text += '\n';
    else {
      for (const child of node.childNodes) walk(child);
      if (/^(?:P|LI|PRE|DIV|H[1-6])$/u.test(node.nodeName)) text += '\n';
    }
  };
  walk(element);
  return text.slice(0, MAX_CHARS).trim();
};

/** The quoted lines under a pressed reference, as a quote is written: the reference begins its line. `''` when it heads no quote. */
export function quotedUnder(pressed: Element | null | undefined): string {
  let at = pressed;
  for (let up = 0; at && up < MAX_UP; up += 1) {
    if (at.nextElementSibling?.nodeName === 'BLOCKQUOTE') return linesOf(at.nextElementSibling);
    // Words before it on its line: it is named in a sentence and heads nothing.
    if ((at.previousSibling?.textContent ?? '').trim() !== '') return '';
    at = at.parentElement;
  }
  return '';
}

type Place = Pick<PullThing, 'owner' | 'name' | 'number' | 'at'>;
const pressedWords = new Map<string, string>();

const placeName = ({ owner, name, number, at }: Place): string | undefined =>
  at === undefined || 'comment' in at || at.line === undefined
    ? undefined
    : JSON.stringify([
        `${owner}/${name}`.toLowerCase(),
        number,
        at.path,
        at.side ?? 'right',
        at.line,
        at.endLine ?? at.line,
      ]);

/** Remembers the words of the reference pressed last for a place; one pressed without words takes the older ones away. */
export function notePressed(place: Place, words: string): void {
  const key = placeName(place);
  if (key === undefined) return;
  pressedWords.delete(key);
  if (words === '') return;
  pressedWords.set(key, words);
  for (const oldest of pressedWords.keys()) {
    if (pressedWords.size <= MAX_PLACES) break;
    pressedWords.delete(oldest);
  }
}

/** The words the place was pressed with. */
export const wordsPressed = (place: Place): string | undefined => pressedWords.get(placeName(place) ?? '');

const wordsOf = (line: string): ReadonlySet<string> => new Set(line.match(/[\p{L}\p{N}_]+/gu) ?? []);

/**
 * Whether the lines a quote leads to hold any line of it. It answers `false` only when it is sure: a chat draws a quote as Markdown, which
 * takes signs away, so the words of a line are compared and more than half of them are enough; a quote of brackets alone says nothing.
 */
export function stillThere(lines: readonly string[], quoted: string): boolean {
  const asked = quoted
    .split('\n')
    .map(wordsOf)
    .filter(words => words.size > 1);
  if (asked.length === 0) return true;
  const shown = lines.map(wordsOf);
  return asked.some(words => shown.some(line => [...words].filter(word => line.has(word)).length > words.size / 2));
}
