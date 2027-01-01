/**
 * THE PARTS OF ONE PAGE OF A DESIGN, AND OF A TEXT SOMEBODY SAYS YES TO (a spec, plans), in their order: text, drawings, pictures. What is approved is shown whole, so a part is a drawing or a picture
 * only where there is no doubt about it, and all the rest stays text, letter for letter:
 *
 *  - A DRAWING is a part of Durian Markdown: a closed block at the edge of the page whose words name one (`opensDrawnFence`: a file tree, a chart, a diagram, a
 *    table of tiers …), a formula between two lines `$$`, or tabs and rows that open (`:::tabs`), from their first line to their last. Where a block begins and ends is told by the one
 *    reader of an approved text (`writtenLines`), so a block that only quotes another stays the code it is. Its `source` is what the page would
 *    show of it as text, and a sign nobody sees stands in it by its number, in the drawing too.
 *  - A SENTENCE with a formula or a small part in it (`$x^2$`, `:spark[3,5]`) is drawn as one piece, from empty line to empty line, with its `source`.
 *  - THE LIST OF THE HEADINGS (`::toc` on a line of its own) is a drawing made of this page's headings.
 *  - WHAT IS FOR ONE READER ONLY (`:::human`, `:::llm`) is never folded away: whoever says yes sees it. Its two lines become the marks `for` and
 *    `end`, and what stands between them is parts as everywhere else.
 *  - A PICTURE is a line of its own, `![words](pictures/bed.png)`, that names a picture of this very version.
 *  - A FILE is such a line in a text that has no pictures of its own (a spec, plans): `![words](media:bed.png)` or `![words](@path)`, a picture of the
 *    ferret's. Its words and its address always stand under it, so a file that changes, or is gone, hides nothing of what is approved.
 *
 * The page is drawn by it, and `fy` and the daemon ask it which pictures the page would show (`design-pictures.ts`): one rule, never two.
 */
import { closesBox, opensDrawnBox, opensDrawnFence } from '@ferretry/std/drawn-parts';
import { everySignSeen } from '@ferretry/std';
import type { DesignPicture } from './design.ts';
import { letterForLetter, mayHideWords, type WrittenLine, writtenLines } from './plan-letters.ts';

/** A picture as far as its place in a page goes. */
type Named = Pick<DesignPicture, 'path'>;

export type PagePart<P extends Named = DesignPicture> =
  /** `written`: as it goes to the page. `plain`: the same lines as their author wrote them. */
  | { readonly kind: 'text'; readonly written: string; readonly plain: string }
  /** `block`: the block alone, for the reader that draws it. `lines`: how many it holds. */
  | {
      readonly kind: 'drawing';
      readonly block: string;
      readonly source: string;
      readonly plain: string;
      readonly lines: number;
    }
  /** `written`: as it is drawn, and looked at. `source`: the same lines letter for letter. */
  | {
      readonly kind: 'sentence';
      readonly written: string;
      readonly source: string;
      readonly plain: string;
      readonly lines: number;
    }
  /** What follows, up to `end`, is for one reader only; `line`: the line that says so, as its author wrote it. */
  | { readonly kind: 'for'; readonly reader: 'human' | 'llm'; readonly line: string }
  | { readonly kind: 'end' }
  /** `line`: which line of the page it is, from 1 on. */
  | { readonly kind: 'picture'; readonly words: string; readonly picture: P; readonly line: number }
  /** `block`: the line alone, for the reader that draws it. */
  | { readonly kind: 'file'; readonly words: string; readonly address: string; readonly block: string };

const PICTURE = /^!\[([^[\]]*)\]\(([^()<>"'\\&]+)\)[ \t]*$/u;

/** An address of a file of the ferret's, as every text names one. */
const FILE = /^(?:media:|@)\S+$/u;

/** Whether a comment of HTML is still open behind this line, which another reader would hide with all that stands in it. */
const inComment = (line: string, open: boolean): boolean => {
  let from = 0;
  let inside = open;
  for (;;) {
    const at = line.indexOf(inside ? '-->' : '<!--', from);
    if (at < 0) return inside;
    from = at + 3;
    inside = !inside;
  }
};

/** The place in `written` of the line that ends the box `from` opens; undefined: none does. What stands in a block of code ends nothing. */
const boxEnd = (written: readonly WrittenLine[], raw: readonly string[], from: number): number | undefined => {
  let code = false;
  for (let index = from + 1; index < written.length; index += 1) {
    const line = written[index] as WrittenLine;
    if (line.opens !== undefined) code = true;
    else if (line.closes === true) code = false;
    else if (!code && closesBox(raw[line.at] ?? '')) return index;
    // One box in another is no box for the reader that draws.
    else if (!code && /^:::[a-z]/u.test(raw[line.at] ?? '')) return undefined;
  }
  return undefined;
};

/**
 * The place in `parts` behind all that stands in the box for one reader that begins at `at`: of its end, or behind the last part when it has none.
 * It is never before `at`, so who goes on from there comes to an end.
 */
export const boxUpTo = (parts: readonly { readonly kind: PagePart['kind'] }[], at: number): number => {
  const end = parts.findIndex((each, index) => index > at && each.kind === 'end');
  return end < 0 ? parts.length : end;
};

/** The line alone that begins a formula and ends it. */
const FORMULA = /^\$\$[ \t]*$/u;

/**
 * The place in `written` of the line that ends the formula `from` begins; undefined: none does before an empty line or the end of a box, nothing
 * stands in it, or it may hold words nobody sees.
 */
const formulaEnd = (written: readonly WrittenLine[], raw: readonly string[], from: number): number | undefined => {
  for (let index = from + 1; index < written.length; index += 1) {
    const own = raw[written[index]?.at ?? -1] ?? '';
    if (own.trim() === '' || closesBox(own) || mayHideWords(own)) return undefined;
    if (FORMULA.test(own)) return index > from + 1 ? index : undefined;
  }
  return undefined;
};

const READER = /^:::(human|llm)(?![\w-])/u;

/** The list of the headings, and how deep it goes, as Durian reads it: three steps when nothing is said. */
const CONTENTS = /^::toc(?:\{depth=([2-4])\})?[ \t]*$/u;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(?=\S)(.*?)(?:[ \t]+#*)?[ \t]*$/u;

/** The headings of a page down to `depth` as a list, each by its letters; empty: it has none. */
const headingsOf = (written: readonly WrittenLine[], raw: readonly string[], depth: number): string => {
  const out: string[] = [];
  let code = false;
  // In tabs and in rows that open, a heading is the name of one.
  let names = false;
  for (const line of written) {
    if (line.opens !== undefined) code = true;
    else if (line.closes === true) code = false;
    else if (!code) {
      const own = raw[line.at] ?? '';
      names = /^:::(?:tabs|accordion)(?![\w-])/u.test(own) || (names && !closesBox(own));
      const [, marks = '', words = ''] = HEADING.exec(own) ?? [];
      if (!names && marks.length > 1 && marks.length <= depth)
        out.push(`${'  '.repeat(marks.length - 2)}- ${letterForLetter(words).trimStart()}`);
    }
  }
  return out.join('\n');
};

/** A piece of a text, as it goes to the page and as its author wrote it. */
interface TextPiece {
  readonly written: string;
  readonly plain: string;
}

/** The lines of a text in its pieces: one begins behind an empty line, outside a block of code, with a line at the very edge. */
const inPieces = (lines: readonly WrittenLine[]): readonly (readonly WrittenLine[])[] => {
  const pieces: WrittenLine[][] = [];
  let code = false;
  let gap = true;
  for (const line of lines) {
    const empty = !code && line.text.trim() === '';
    if (!empty) {
      if (gap && !code && /^\S/u.test(line.text)) pieces.push([]);
      if (pieces.length === 0) pieces.push([]);
      pieces.at(-1)?.push(line);
    } else pieces.at(-1)?.push(line);
    gap = empty;
    if (line.opens !== undefined) code = true;
    else if (line.closes === true) code = false;
  }
  return pieces;
};

/**
 * A text taken apart where a page would part it anyway: at an empty line, outside a block of code, in front of a line at the very edge (what stands
 * further in may be words of the list above it). All of them in their order are the whole text but for the empty lines between them.
 */
export const textPieces = (markdown: string, live?: Parameters<typeof letterForLetter>[1]): readonly TextPiece[] => {
  const raw = markdown.split(/\r\n|\r|\n/u);
  return inPieces(writtenLines(markdown, live)).map(lines => ({
    written: lines
      .map(line => line.text)
      .join('\n')
      .trimEnd(),
    plain: raw
      .slice(lines[0]?.at ?? 0, (lines.at(-1)?.at ?? 0) + 1)
      .join('\n')
      .trimEnd(),
  }));
};

export const pageParts = <P extends Named = DesignPicture>(
  markdown: string,
  live: Parameters<typeof letterForLetter>[1],
  /** The pictures of this version; undefined: the text has none of its own, and names files of its ferret's. */
  pictures: readonly P[] | undefined,
): readonly PagePart<P>[] => {
  const raw = markdown.split(/\r\n|\r|\n/u);
  const written = writtenLines(markdown, { ...live, beside: true, sourced: true });
  const letters = writtenLines(markdown, live);
  const named = new Map((pictures ?? []).map(picture => [picture.path, picture]));
  const parts: PagePart<P>[] = [];
  const byLetters = new Map(written.map((line, index) => [line, letters[index]?.text]));
  let text: WrittenLine[] = [];
  const sourceOf = (lines: readonly WrittenLine[]): string =>
    lines.map(line => byLetters.get(line) ?? line.text).join('\n');
  const pushText = (lines: readonly WrittenLine[]): void => {
    const first = lines[0]?.at;
    const last = lines.at(-1)?.at;
    if (first !== undefined && last !== undefined && lines.some(line => line.text.trim() !== ''))
      parts.push({
        kind: 'text',
        written: lines.map(line => line.text).join('\n'),
        plain: raw.slice(first, last + 1).join('\n'),
      });
  };
  const endText = (): void => {
    let plain: WrittenLine[] = [];
    for (const piece of text.some(line => line.sourced === true) ? inPieces(text) : [text]) {
      if (!piece.some(line => line.sourced === true)) {
        plain.push(...piece);
        continue;
      }
      pushText(plain);
      plain = [];
      const lines = piece.slice(0, piece.findLastIndex(line => line.text.trim() !== '') + 1);
      const [from, upto] = [lines[0]?.at ?? 0, lines.at(-1)?.at ?? 0];
      parts.push({
        kind: 'sentence',
        written: lines.map(line => line.text).join('\n'),
        source: sourceOf(lines),
        plain: raw.slice(from, upto + 1).join('\n'),
        lines: upto - from + 1,
      });
    }
    pushText(plain);
    text = [];
  };
  const blank = (at: number): boolean => (raw[at] ?? '').trim() === '';
  /** A part that is drawn: the lines `from`…`upto` of what goes to the page, and the block the reader draws of it. */
  const draw = (from: number, upto: number, block: string, above: readonly WrittenLine[] = []): void => {
    endText();
    const [first, last] = [written[from] as WrittenLine, written[upto] as WrittenLine];
    parts.push({
      kind: 'drawing',
      block: everySignSeen(block),
      source: sourceOf([...above, ...written.slice(from, upto + 1)]),
      plain: raw.slice(first.at, last.at + 1).join('\n'),
      lines: last.at - first.at - 1,
    });
  };
  let hidden = false;
  /** Where the box for one reader ends that stands open. */
  let forOne: number | undefined;
  for (let index = 0; index < written.length; index += 1) {
    const line = written[index] as WrittenLine;
    if (line.opens !== undefined) {
      let upto = index + 1;
      while (upto < written.length - 1 && written[upto]?.closes !== true) upto += 1;
      const ends = written[upto]?.closes === true;
      const above = text.at(-1)?.names === true ? text.length - 1 : text.length;
      if (ends && !hidden && line.word !== undefined && opensDrawnFence(line.word)) {
        const names = text.slice(above);
        text = text.slice(0, above);
        // The reader that draws knows only a mark at the edge for the end of a block. This one takes it further in too, so it is written anew.
        const closed = (written[upto] as WrittenLine).at;
        draw(index, upto, [...raw.slice(line.at, closed), line.opens.mark].join('\n'), names);
      } else text.push(...written.slice(index, upto + 1));
      index = upto;
      continue;
    }
    const own = raw[line.at] ?? '';
    if (index === forOne) {
      endText();
      parts.push({ kind: 'end' });
      forOne = undefined;
      continue;
    }
    const [, reader] = hidden ? [] : (READER.exec(own) ?? []);
    if (reader === 'human' || reader === 'llm') {
      forOne = boxEnd(written, raw, index);
      if (forOne !== undefined) {
        endText();
        parts.push({ kind: 'for', reader, line: everySignSeen(own.trimEnd()) });
        continue;
      }
    }
    const [contents, depth = '3'] = hidden ? [] : (CONTENTS.exec(own) ?? []);
    const headings = contents === undefined ? '' : headingsOf(written, raw, Number(depth));
    if (headings !== '') {
      endText();
      parts.push({ kind: 'drawing', block: headings, source: letters[index]?.text ?? own, plain: own, lines: 1 });
      continue;
    }
    const box = hidden
      ? undefined
      : opensDrawnBox(own)
        ? boxEnd(written, raw, index)
        : FORMULA.test(own) && blank(line.at - 1)
          ? formulaEnd(written, raw, index)
          : undefined;
    if (box !== undefined) {
      draw(index, box, raw.slice(line.at, (written[box] as WrittenLine).at + 1).join('\n'));
      index = box;
      continue;
    }
    const [, words = '', path = ''] = PICTURE.exec(own) ?? [];
    const alone = !hidden && blank(line.at - 1) && blank(line.at + 1);
    const picture = alone ? named.get(path.replace(/^\.\//u, '')) : undefined;
    if (picture !== undefined) {
      endText();
      parts.push({ kind: 'picture', words, picture, line: line.at + 1 });
      continue;
    }
    if (alone && pictures === undefined && FILE.test(path)) {
      endText();
      parts.push({ kind: 'file', words, address: path, block: everySignSeen(own.trimEnd()) });
      continue;
    }
    if (line.names !== true) hidden = inComment(own, hidden);
    text.push(line);
  }
  endText();
  return parts;
};
