/**
 * WORDS MARKED IN AN OPEN FILE ARE QUOTED WITH THE FILE AND ITS LINES (`@src/a.ts:12-18`): the ferret's file view, its diff and a project's
 * file. A file is drawn as ONE `<pre>` beside its numbers (`files-views.tsx`), so the lines are counted in the text before the marks; a
 * diff says each row's new number itself. A drawn Markdown page or a preview has no lines, and names the file alone.
 */
import { fileQuoteFrom, type QuotedLines, type QuoteFrom, QuoteSource, useViewPlace } from '@ferretry/app';
import type { ReactNode } from 'react';

const breaks = (text: string): number => text.split('\n').length - 1;
/** The empty lines a mark starts with: they are not quoted, so they are not counted either. */
const emptyStart = (text: string): string => /^(?:[^\S\n]*\n)+/u.exec(text)?.[0] ?? '';

/** The marked part of the text in `node`, and what stands before it in there. */
const markedIn = (node: Element, marked: Range): { readonly before: string; readonly text: string } => {
  const upTo = (container: Node, offset: number): string => {
    const part = document.createRange();
    part.selectNodeContents(node);
    part.setEnd(container, offset);
    return part.toString();
  };
  const before = node.contains(marked.startContainer) ? upTo(marked.startContainer, marked.startOffset) : '';
  const until = node.contains(marked.endContainer)
    ? upTo(marked.endContainer, marked.endOffset)
    : (node.textContent ?? '');
  return { before, text: until.slice(before.length) };
};

/** The part of the page that holds all the marks. */
const holder = (marked: Range): Element | null => {
  const node = marked.commonAncestorContainer;
  return node instanceof Element ? node : node.parentElement;
};

/** The numbered lines the marks cover; nothing where no code is marked. */
export const linesMarked = (marked: Range): QuotedLines | undefined => {
  const around = holder(marked);
  const code = around?.closest('.kt-fs-pre') ?? around?.querySelector('.kt-fs-pre');
  if (code == null || !marked.intersectsNode(code)) return undefined;
  const { before, text } = markedIn(code, marked);
  if (text.trim() === '') return undefined;
  const empty = emptyStart(text);
  const line = 1 + breaks(before) + breaks(empty);
  return { line, endLine: line + breaks(text.slice(empty.length).trimEnd()) };
};

/** The rows of a diff the marks cover: their lines in the file as it is now, or the fact that they are gone from it. */
export const diffLinesMarked = (marked: Range): QuotedLines | 'deleted' | undefined => {
  const around = holder(marked);
  const one = around?.closest('[data-diff-line]');
  const rows = one == null ? [...(around?.querySelectorAll('[data-diff-line]') ?? [])] : [one];
  const numbers: number[] = [];
  let deleted = false;
  for (const row of rows) {
    const words = row.querySelector('[data-diff-text]');
    if (words === null || !marked.intersectsNode(words) || markedIn(words, marked).text.trim() === '') continue;
    if (row.getAttribute('data-diff-line') === 'del') deleted = true;
    const now = Number(row.getAttribute('data-diff-now') ?? '');
    if (now > 0) numbers.push(now);
  }
  if (numbers.length === 0) return deleted ? 'deleted' : undefined;
  // In two halves the rows do not come in the order of the file.
  return { line: Math.min(...numbers), endLine: Math.max(...numbers) };
};

export const fileQuoteAt = (path: string, marked: Range): QuoteFrom => {
  const rows = diffLinesMarked(marked);
  if (rows !== 'deleted') return fileQuoteFrom(path, rows ?? linesMarked(marked));
  const { token, note } = fileQuoteFrom(path);
  return { token, note: [note ?? '', '(deleted lines)'].filter(part => part !== '').join(' ') };
};

/** Around the drawing of one file. It draws nothing itself and changes no layout. */
export function FileQuote({ path, children }: { readonly path: string; readonly children: ReactNode }) {
  const daemon = useViewPlace()?.daemon;
  if (daemon === undefined) return children;
  return (
    <QuoteSource at={marked => fileQuoteAt(path, marked)} daemon={daemon}>
      {children}
    </QuoteSource>
  );
}
