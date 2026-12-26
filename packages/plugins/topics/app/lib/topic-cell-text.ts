/**
 * A TABLE CELL'S WORDS (topic pages, plan 2): the inline part of the work Markdown, nothing else: `code`, **bold** and *italic*. A cell is
 * text. It is cut into pieces here and the page draws each as a React element, so there is no HTML to write, and no reference or link
 * is made in a cell (a table of 500 rows must not ask the prose renderer 500 times). Anything it does not know stays as the words it is.
 */

export type CellPiece =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'code' | 'bold' | 'italic'; readonly text: string };

const INLINE = /`([^`\n]+)`|\*\*([^*\n]+)\*\*|(?<![*\w])\*(?=\S)([^*\n]*?\S)\*(?![*\w])/gu;

export const cellPieces = (text: string): readonly CellPiece[] => {
  const pieces: CellPiece[] = [];
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    const from = match.index;
    if (from > at) pieces.push({ kind: 'text', text: text.slice(at, from) });
    if (match[1] !== undefined) pieces.push({ kind: 'code', text: match[1] });
    else if (match[2] !== undefined) pieces.push({ kind: 'bold', text: match[2] });
    else pieces.push({ kind: 'italic', text: match[3] as string });
    at = from + match[0].length;
  }
  if (at < text.length) pieces.push({ kind: 'text', text: text.slice(at) });
  return pieces;
};
