import { DURIAN_CORE_PARTS, DURIAN_FOLDER_PARTS } from './durian-parts.ts';

/**
 * WHAT OF A TEXT IS DRAWN AS A PART, told by the line that opens it, for a page that has to know it before the text is read (a design, a spec, plans:
 * their text stands letter for letter, and a part is drawn beside it). The chat asks nobody: Durian reads its whole text.
 *
 * It stands here because two contracts must agree on it: the Board's, which divides a page a person says yes to, and Conversation's, which draws the
 * parts. A contract that read the other one for these words would close every open page of whoever reads the first.
 *
 * WHAT DURIAN READS IS DRAWN. Its words are in `durian-parts.ts`, written from the installed release, so a part that a release adds is drawn with nobody
 * naming it here. What is not stands in {@link NOT_BY_A_FENCE}, each with its reason.
 */

/** The boxes: a line of three colons opens them, no fence. */
const BOX_WORDS = ['tabs', 'accordion', 'columns'] as const;
/** The parts a fence does not open, or that are not drawn by their word alone. */
const NOT_BY_A_FENCE: ReadonlySet<string> = new Set([
  ...BOX_WORDS,
  // For whom a piece of the text is: an opening of three colons too.
  'human',
  'llm',
  // A list of sources is drawn only where the same text cites one, which the reader finds out by itself.
  'references',
  // Names files of a repository, which a text here does not have.
  'codewalk',
]);

/**
 * The parts Durian keeps in folders of their own (`packages/plugins/conversation/app/hypermedia/late-parts.tsx`). An old message may mean code by the same word, and a part
 * may be written wrong: one with a mistake in it is the code block it is, that one alone (`packages/plugins/conversation/app/hypermedia/parse-message.ts`).
 */
export const DRAWN_PART_WORDS: ReadonlySet<string> = new Set(
  DURIAN_FOLDER_PARTS.filter(word => !NOT_BY_A_FENCE.has(word)),
);

/** The diagrams with a small language of their own, drawn by one engine (`packages/plugins/conversation/app/hypermedia/late-diagram.tsx`). The same rule holds for them. */
export const DIAGRAM_WORDS: ReadonlySet<string> = new Set(['state', 'class', 'er']);

/** Every word a fence draws a part by. */
const DRAWN_WORDS: ReadonlySet<string> = new Set([
  ...DURIAN_CORE_PARTS.filter(word => !NOT_BY_A_FENCE.has(word)),
  ...DRAWN_PART_WORDS,
  // Names a terminal goes by too.
  ...['console', 'shellsession'],
  // Ferretry's own (`contract/interactive.ts` of Conversation).
  'interactive',
]);

/** Whether the words behind a fence's mark (`filetree title="The shed"`) make it a part that is drawn. */
export const opensDrawnFence = (info: string): boolean => {
  const [word = '', next = ''] = info.trim().split(/\s+/u, 2);
  // Data a reader opens and shuts: `json explore`.
  return DRAWN_WORDS.has(word) || next === 'explore';
};

const BOX = new RegExp(`^:::(?:${BOX_WORDS.join('|')})(?![\\w-])`, 'u');
/** Whether a line opens a box that is drawn: tabs, rows that open, or columns. It ends at a line of three colons. */
export const opensDrawnBox = (line: string): boolean => BOX.test(line);
export const closesBox = (line: string): boolean => /^:::[ \t]*$/u.test(line);

/**
 * A DRAWING IN A LANGUAGE THAT IS NO LONGER DRAWN, found in a text a ferret writes. A ferret that started before its teaching changed goes on writing it,
 * and the person then reads code. So the ferret is told in the answer to its command (`packages/cli/src/lib/old-drawings-line.ts`; for a design's folder, which
 * Board reads itself, `packages/plugins/board/cli/lib/design-folder.ts`), and once with a next message when it wrote one in its chat (`packages/plugins/conversation/daemon/turns/lib/old-drawings.ts`).
 *
 * ONLY A FENCE COUNTS. A text that talks about Mermaid, in a sentence, in `a code span` or in an example inside a longer fence, holds no drawing.
 */
const NAMES: ReadonlyMap<string, string> = new Map([
  ['mermaid', 'Mermaid'],
  ['fy-render', 'fy-render'],
]);

/** A line that opens or closes a fence wherever it stands: in a document's field, a quote or a list. */
const FENCE_LINE = /^[ \t>]*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(`{3,}|~{3,})[ \t]*([^\s`]*)(.*)$/u;

/** The languages of an older Ferretry a text draws in, by the name a reader knows them by, in the order they come. One walk over its lines. */
export function oldDrawings(text: string): readonly string[] {
  if (![...NAMES.keys()].some(word => text.includes(word))) return [];
  const found = new Set<string>();
  let open: string | undefined;
  for (const line of text.split(/\r\n?|\n/u)) {
    const [, run, word = '', rest = ''] = FENCE_LINE.exec(line) ?? [];
    // Marks that close on the same line are a code span, not a fence.
    if (run === undefined || (run.startsWith('`') && rest.includes('`'))) continue;
    if (open === undefined) {
      open = run;
      const name = NAMES.get(word);
      if (name !== undefined) found.add(name);
    } else if (run[0] === open[0] && run.length >= open.length && word === '' && rest.trim() === '') open = undefined;
  }
  return [...found];
}

/** The one line that says it of these texts, with what to write instead; nothing when none of them holds such a drawing. */
export function oldDrawingsLine(texts: readonly string[]): string | undefined {
  const names = [...new Set(texts.flatMap(oldDrawings))];
  if (names.length === 0) return undefined;
  const parts = names.includes('fy-render')
    ? 'graph, sequence, state, chart or interactive'
    : 'graph, sequence, state or chart';
  return names.length === 1
    ? `${names[0]} shows as code here. Write it as ${parts}.`
    : `${names.join(' and ')} show as code here. Write them as ${parts}.`;
}

/** A formula in a sentence is drawn too: which dollar signs open one. */
export { formulaEndAt, isFormulaInWords } from './formula-signs.ts';
