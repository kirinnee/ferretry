/**
 * WHAT OF A TEXT IS DRAWN AS A PART, told by the line that opens it, for a page that has to know it before the text is read (a design, a spec, plans:
 * their text stands letter for letter, and a part is drawn beside it). The chat asks nobody: Durian reads its whole text.
 *
 * It stands here because two contracts must agree on it: the Board's, which divides a page a person says yes to, and Conversation's, which draws the
 * parts. A contract that read the other one for these words would close every open page of whoever reads the first.
 * `packages/plugins/conversation/tests/unit/app/hypermedia/plain-fences.test.ts` holds it to the installed release's own part names.
 */

/**
 * The parts Durian keeps in folders of their own (`packages/plugins/conversation/app/hypermedia/late-parts.tsx`). An old message may mean code by the same word, and a part
 * may be written wrong: one with a mistake in it is the code block it is, that one alone (`packages/plugins/conversation/app/hypermedia/parse-message.ts`).
 * A release that adds a part fails the test named above until it is drawn.
 */
export const DRAWN_PART_WORDS: ReadonlySet<string> = new Set([
  ...[
    'audio',
    'calendar',
    'chart-kinds',
    'compare',
    'compare-image',
    'diff',
    'downloads',
    'explore',
    'fishbone',
    'flame',
  ],
  ...['gallery', 'gantt', 'glossary', 'graph', 'http', 'log', 'lottie', 'map', 'math', 'pdf', 'sankey', 'sequence'],
  ...['stacktrace', 'stats', 'timeline', 'trace', 'venn', 'video', 'wardley', 'weather'],
]);

/** The diagrams with a small language of their own, drawn by one engine (`packages/plugins/conversation/app/hypermedia/late-diagram.tsx`). The same rule holds for them. */
export const DIAGRAM_WORDS: ReadonlySet<string> = new Set(['state', 'class', 'er']);

/** The parts Durian had from the start, with the names a terminal goes by too. */
const FIRST_PART_WORDS: ReadonlySet<string> = new Set([
  ...['terminal', 'console', 'shellsession', 'filetree', 'editor', 'tierlist', 'alignment', 'animation', 'chart'],
  // Ferretry's own (`contract/interactive.ts` of Conversation).
  'interactive',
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
