/**
 * WHAT OF A TEXT IS DRAWN AS A PART, told by the line that opens it, for a page that has to know it before the text is read (a design, a spec, plans:
 * their text stands letter for letter, and a part is drawn beside it). The chat asks nobody: Durian reads its whole text.
 * `tests/unit/app/hypermedia/plain-fences.test.ts` holds it to the installed release's own part names.
 */
import { DIAGRAM_WORDS, DRAWN_PART_WORDS } from './durian-fences.ts';

/** The parts Durian had from the start, with the names a terminal goes by too. */
const FIRST_PART_WORDS: ReadonlySet<string> = new Set([
  ...['terminal', 'console', 'shellsession', 'filetree', 'editor', 'tierlist', 'alignment', 'animation', 'chart'],
]);

/** Whether the words behind a fence's mark (`filetree title="The shed"`) make it a part that is drawn. */
export const opensDrawnFence = (info: string): boolean => {
  const [word = '', next = ''] = info.trim().split(/\s+/u, 2);
  return (
    FIRST_PART_WORDS.has(word) ||
    DRAWN_PART_WORDS.has(word) ||
    DIAGRAM_WORDS.has(word) ||
    // Data a reader opens and shuts: `json explore`.
    next === 'explore'
  );
};

/** Whether a line opens a box that is drawn: tabs, or rows that open. It ends at a line of three colons. */
export const opensDrawnBox = (line: string): boolean => /^:::(?:tabs|accordion)(?![\w-])/u.test(line);
export const closesBox = (line: string): boolean => /^:::[ \t]*$/u.test(line);
