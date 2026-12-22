/**
 * Syntax colours for the Files diff, by the app's one highlighter (`highlightToHtml`).
 *
 * Each hunk is read as TWO texts, the old side (context + removed) and the new side (context + added), and each is
 * highlighted whole, so a multi-line string or comment stays right across the lines of a hunk. Each side's markup is then
 * split into one string per line, every span closed at the end of its line and reopened on the next, so a row can be
 * drawn on its own. A context line takes its colours from the new side. A hunk the highlighter will not colour (no
 * language, too big, a parser that threw) stays plain: its rows are `null`.
 *
 * A BIG DIFF STAYS PLAIN. Colouring costs about 0.2 ms a row on the main thread (Chromium, one 8-core test server, a diff of
 * ordinary TypeScript, the same page with and without a language, median of 9 loads): +30 ms at 123 rows, +51 at 205,
 * +92 at 410, +104 at 533, +199 at 1,025 and +741 at 3,997 (the most a diff renders). A diff opens at most 100 ms slower
 * than plain up to `COLOUR_ROW_LIMIT` rows, so a diff with more rows than that is left plain.
 */
import type { DiffLine } from './files-model.ts';

/** The most rows of a diff that are coloured by syntax (measured above); a bigger diff is drawn plain. */
export const COLOUR_ROW_LIMIT = 400;

/** The most characters coloured: 400 rows of 1,000 characters took the highlighter 160 to 800 ms (minified files), so this keeps it near 100. */
export const COLOUR_CHAR_LIMIT = 60_000;

type Highlight = (code: string, lang: string | undefined) => string | null;

const TOKEN = /<span[^>]*>|<\/span>|\n/gu;

/** Highlighter markup split at its newlines: one balanced fragment per line (a closing `</span>` for every open one). */
export const splitHighlighted = (html: string): string[] => {
  const lines: string[] = [];
  const open: string[] = [];
  let line = open.join('');
  let from = 0;
  for (const match of html.matchAll(TOKEN)) {
    const token = match[0];
    line += html.slice(from, match.index);
    from = match.index + token.length;
    if (token === '\n') {
      lines.push(line + '</span>'.repeat(open.length));
      line = open.join('');
    } else if (token === '</span>') {
      open.pop();
      line += token;
    } else {
      open.push(token);
      line += token;
    }
  }
  lines.push(line + html.slice(from) + '</span>'.repeat(open.length));
  return lines;
};

/** Highlighted markup for one side's rows, one entry per row, or `null` when it is not coloured. */
const sideMarkup = (rows: readonly DiffLine[], lang: string | undefined, highlight: Highlight): string[] | null => {
  const html = highlight(rows.map(row => row.text).join('\n'), lang);
  if (html === null) return null;
  const split = splitHighlighted(html);
  return split.length === rows.length ? split : null;
};

/** The markup of every row of `lines` (same order): `null` for a row that is drawn as plain text. */
export const highlightDiffRows = (
  lines: readonly DiffLine[],
  lang: string | undefined,
  highlight: Highlight,
): (string | null)[] => {
  const out: (string | null)[] = lines.map(() => null);
  if (lang === undefined || lines.length > COLOUR_ROW_LIMIT) return out;
  if (lines.reduce((sum, line) => sum + line.text.length, 0) > COLOUR_CHAR_LIMIT) return out;
  let start = 0;
  while (start < lines.length) {
    // A hunk runs from its header to the next header or file header.
    let end = start + 1;
    while (end < lines.length && lines[end]?.kind !== 'hunk' && lines[end]?.kind !== 'meta') end++;
    const oldRows: number[] = [];
    const newRows: number[] = [];
    for (let at = start; at < end; at++) {
      const kind = lines[at]?.kind;
      if (kind === 'ctx' || kind === 'del') oldRows.push(at);
      if (kind === 'ctx' || kind === 'add') newRows.push(at);
    }
    const old = sideMarkup(
      oldRows.map(at => lines[at] as DiffLine),
      lang,
      highlight,
    );
    const next = sideMarkup(
      newRows.map(at => lines[at] as DiffLine),
      lang,
      highlight,
    );
    if (old) for (const [index, at] of oldRows.entries()) if (lines[at]?.kind === 'del') out[at] = old[index] ?? null;
    if (next) for (const [index, at] of newRows.entries()) out[at] = next[index] ?? null;
    start = end;
  }
  return out;
};
