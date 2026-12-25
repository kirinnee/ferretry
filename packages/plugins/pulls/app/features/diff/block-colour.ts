/**
 * Syntax colour for a hunk, one SIDE at a time. A highlighter reads text, not lines: a comment, a template string or a
 * block that runs over several lines is only right when it sees all of them. So each side of a hunk (the old file's
 * lines, the new file's lines) is highlighted as ONE block of text and the result is cut back into lines, with any
 * span that crosses a line break closed at the end of that line and opened again on the next.
 *
 * PURE over the app's highlighter: markup in, markup out. The only markup this ever holds is what that highlighter
 * made (its `span` tags around text it escaped), so what it returns is as safe as one line of it would be.
 */
import type { Highlight } from '@ferretry/app';
import type { DiffHunk, DiffLine } from '../../../contract/diff-hunks.ts';

/** The highlighter's tags are `span`s and nothing else; text between them is escaped. A newline ends a line. */
const TOKEN = /<span[^>]*>|<\/span>|\n|[^<\n]+|</gu;

/**
 * Highlighted markup cut into one string per line. Every string is balanced (each span a line opens, it closes), so a
 * line is drawn on its own and still carries the colour of a construct that began on an earlier one.
 */
export function splitHighlighted(html: string): readonly string[] {
  const lines: string[] = [];
  const open: string[] = [];
  let line = '';
  for (const match of html.matchAll(TOKEN)) {
    const token = match[0];
    if (token === '\n') {
      lines.push(line + '</span>'.repeat(open.length));
      line = open.join('');
    } else {
      if (token.startsWith('<span')) open.push(token);
      else if (token === '</span>') open.pop();
      line += token;
    }
  }
  lines.push(line + '</span>'.repeat(open.length));
  return lines;
}

/** The markup of each line of `texts`, highlighted together; `undefined` where the language is unknown or it did not fit. */
export function highlightBlock(
  texts: readonly string[],
  lang: string | undefined,
  highlight: Highlight,
): readonly string[] | undefined {
  if (texts.length === 0) return undefined;
  const html = highlight(texts.join('\n'), lang);
  if (html === null) return undefined;
  const lines = splitHighlighted(html);
  // A highlighter that did not keep the line breaks leaves no way to tell which text is which: plain text, never a guess.
  return lines.length === texts.length ? lines : undefined;
}

/** Coloured markup per line, for the old side and the new side of one hunk. A context line is on both. */
export interface HunkColour {
  readonly old: ReadonlyMap<DiffLine, string>;
  readonly new: ReadonlyMap<DiffLine, string>;
}

const sideOf = (
  lines: readonly DiffLine[],
  lang: string | undefined,
  highlight: Highlight,
): ReadonlyMap<DiffLine, string> => {
  const marked = highlightBlock(
    lines.map(line => line.text),
    lang,
    highlight,
  );
  return new Map(marked === undefined ? [] : lines.map((line, index) => [line, marked[index] as string] as const));
};

/** Highlights the old side and the new side of a hunk, each as one block, with the component's highlighter (`useHighlight`). */
export function hunkColour(hunk: DiffHunk, lang: string | undefined, highlight: Highlight): HunkColour {
  if (lang === undefined) return { old: new Map(), new: new Map() };
  return {
    old: sideOf(
      hunk.lines.filter(line => line.kind !== 'add'),
      lang,
      highlight,
    ),
    new: sideOf(
      hunk.lines.filter(line => line.kind !== 'del'),
      lang,
      highlight,
    ),
  };
}

/** The coloured markup a line is drawn with on `side` (a unified row is one line: a removed line is old, the rest new). */
export const colourOf = (colour: HunkColour, line: DiffLine, side: 'left' | 'right' | 'unified'): string | undefined =>
  (side === 'left' || (side === 'unified' && line.kind === 'del') ? colour.old : colour.new).get(line);
