/**
 * HOW DURIAN FINDS A FENCE, AND WHICH FENCE WORDS IT READS AS A PART THAT WE SHOW AS THE CODE IT IS. Both halves need it: the app
 * reads a message with it (`app/hypermedia/held-fence-parse.ts`) and `fy render check` checks the same reading (`cli/reading/check.ts`).
 *
 * Durian 0.12.0 made parts of many ordinary code words (`diff`, `log`, `http`, `class`, `map` …). A message written before that means a
 * code block by them, and none of those parts is drawn here, so {@link plainFences} renames the word before Durian reads the text: Durian
 * then sees a fence in a language it does not know, which is Markdown's own code block, and {@link writtenLanguage} gives the word back.
 */

/** Durian's own fence pattern (`src/core/dh-lib.ts`): any indent, a run of three or more backticks or tildes, an info string. */
export const DURIAN_FENCE = /^(\s*)(`{3,}|~{3,})\s*([^\s`{]*)(.*)$/u;

/** Where Durian ends a fence (its `closeFence`): the next line that, trimmed, is nothing but this fence's own character, at least as long. */
export function durianCloser(lines: readonly string[], from: number, fence: string): number {
  for (let j = from + 1; j < lines.length; j++) {
    const trimmed = (lines[j] ?? '').trim();
    if (
      trimmed.startsWith((fence[0] ?? '`').repeat(fence.length)) &&
      /^[`~]+$/u.test(trimmed) &&
      trimmed.length >= fence.length
    )
      return j;
  }
  return -1;
}

/** The fences Durian's line scan finds, which are the ones it splits the message at. A fence it never closes swallows the rest. */
export function durianFences(
  lines: readonly string[],
): readonly { readonly open: number; readonly close: number | null }[] {
  const found: { open: number; close: number | null }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const fence = DURIAN_FENCE.exec(lines[i] ?? '')?.[2];
    if (fence === undefined) continue;
    const close = durianCloser(lines, i, fence);
    found.push({ open: i, close: close < 0 ? null : close });
    if (close < 0) break;
    i = close;
  }
  return found;
}

/**
 * Every fence word Durian reads as a part since 0.6.2 and this app does not draw. `tests/unit/app/hypermedia/plain-fences.test.ts`
 * holds the list to the installed release's own part names, so a release that adds a part fails there until somebody decides about it.
 */
export const PLAIN_FENCE_WORDS: ReadonlySet<string> = new Set([
  ...['state', 'class', 'er', 'audio', 'calendar', 'chart-kinds', 'compare', 'compare-image', 'diff', 'downloads'],
  ...['explore', 'fishbone', 'flame', 'gallery', 'gantt', 'glossary', 'graph', 'http', 'log', 'lottie', 'map', 'math'],
  ...['pdf', 'sankey', 'sequence', 'stacktrace', 'stats', 'timeline', 'trace', 'venn', 'video', 'wardley', 'weather'],
]);

/** The words Durian refuses as a fence, in any case, with an error box above the code. */
const REFUSED_FENCE_WORDS: ReadonlySet<string> = new Set(['svg', 'interactive']);

/** The code words Durian reads as its `explore` part when the info string also says `explore`. */
const EXPLORE_WORDS: ReadonlySet<string> = new Set(['json', 'yaml', 'toml', 'csv']);

/** What a renamed word begins with: no language has it, and it is taken off again before anything is drawn. */
const AS_CODE = 'fy-as-code-';

function isPlainWord(word: string, rest: string): boolean {
  if (PLAIN_FENCE_WORDS.has(word) || REFUSED_FENCE_WORDS.has(word.toLowerCase())) return true;
  return EXPLORE_WORDS.has(word) && rest.split(/\s+/u).includes('explore');
}

/** Renames, in `lines`, every fence {@link isPlainWord} names, and any other `also` names by its opening line. Line numbers do not move. */
export function plainFences(lines: string[], also: (open: number, word: string) => boolean = () => false): boolean {
  let any = false;
  for (const { open } of durianFences(lines)) {
    const parts = DURIAN_FENCE.exec(lines[open] ?? '');
    const word = parts?.[3] ?? '';
    const rest = parts?.[4] ?? '';
    if (parts === null || word === '' || !(isPlainWord(word, rest) || also(open, word))) continue;
    lines[open] = `${parts[0].slice(0, parts[0].length - word.length - rest.length)}${AS_CODE}${word}${rest}`;
    any = true;
  }
  return any;
}

/** The language a code block was written with. */
export const writtenLanguage = (lang: string): string => (lang.startsWith(AS_CODE) ? lang.slice(AS_CODE.length) : lang);

/**
 * Whether {@link writtenBack} is due: `read` holds words {@link plainFences} renamed, and `written`, the message itself, has none that look
 * the same (then only a code block's language is given back, by {@link writtenLanguage}).
 */
export const holdsRenamed = (read: string, written: string): boolean =>
  read.includes(AS_CODE) && !written.includes(AS_CODE);

/** `text` with every renamed fence word as it was written. */
export const writtenText = (text: string): string => text.replaceAll(AS_CODE, '');

/**
 * What was read, with {@link writtenText} in every string of it. DURIAN'S LINE SCAN AND MARKDOWN DISAGREE ABOUT WHAT A FENCE IS: a fence
 * line indented by four, right under a line of text or inside an HTML block is a fence to Durian, so it is renamed, and then code, words
 * or raw text to Markdown. The new word can so stand in any string of a document, not only as a language, and no reader may see it.
 */
export function writtenBack<Read>(read: Read): Read {
  if (typeof read === 'string') return writtenText(read) as Read;
  if (Array.isArray(read)) return read.map(writtenBack) as Read;
  if (read === null || typeof read !== 'object') return read;
  return Object.fromEntries(Object.entries(read).map(([key, value]) => [key, writtenBack(value)])) as Read;
}
