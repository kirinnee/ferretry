/** A text with a yes beside it, written letter for letter (`contract/work/plan-letters.ts`) and laid out as pages of a limited length (pure). */
import { clipText } from '@ferretry/core-asks/contract/v2';
import { everySignSeen } from '@ferretry/std';
import { longerThanAny, type OpenedCode, type WrittenLine, writtenLines } from '../../../contract/index.ts';

const LINE_END = /\r\n|\r|\n/u;
/** The longest line, cut before it is written: a sign written out is five at most (`&amp;`), so the line still fits a page and no sign is parted from what it stands for. */
const cutLines = (text: string, room: number): string =>
  everySignSeen(text)
    .split(LINE_END)
    .flatMap(line => {
      const pieces = [];
      for (let rest = line; ; ) {
        const piece = clipText(rest, room);
        pieces.push(piece);
        rest = rest.slice(piece.length);
        if (rest === '') return pieces;
      }
    })
    .join('\n');

/**
 * The lines as pages, none longer than `room` but for the marks of a code block: the whole text, never a part of it. A code block that runs over
 * the end of a page is closed there and opened again on the next.
 */
const pagesOf = (written: readonly WrittenLine[], room: number): readonly string[] => {
  const pages: string[] = [];
  let lines: string[] = [];
  let size = 0;
  let open: OpenedCode | undefined;
  const turn = (): void => {
    if (open !== undefined) lines.push(open.mark);
    pages.push(lines.join('\n'));
    lines = open === undefined ? [] : [open.line];
    size = open === undefined ? 0 : open.line.length + 1;
  };
  for (const { text, opens, closes } of written) {
    if (size > 0 && size + text.length + 1 > room) turn();
    lines.push(text);
    size += text.length + 1;
    if (closes === true) open = undefined;
    else if (opens !== undefined) open = opens;
  }
  pages.push(lines.join('\n'));
  return pages;
};

/** The whole text as one code block, whose mark is longer than any the text holds. */
const asCode = (text: string): string => {
  const mark = longerThanAny(text);
  return `${mark}\n${text}\n${mark}`;
};

/**
 * The whole text as pages of `room` characters. `most`: when all pages together are longer than that, the text stands there as one code block: a text made
 * almost only of marks doubles when each is shown, and a code block shows them all without that.
 */
export const writtenPages = (markdown: string, room: number, most?: number): readonly string[] => {
  const text = cutLines(markdown, Math.floor(room / 5) - 100);
  const pages = pagesOf(writtenLines(text), room);
  return most !== undefined && pages.reduce((sum, page) => sum + page.length, 0) > most
    ? pagesOf(writtenLines(asCode(text)), room)
    : pages;
};
