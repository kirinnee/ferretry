/**
 * THE `<voice>` TAG: how a reply marks the words that are SPOKEN (voice mode, `docs/voice.md`). One grammar, read by
 * everything that has to agree on what a spoken line is: the transcript draws each one as a speaker line, and Read aloud
 * and Auto-read say only those lines when a reply has any. The parser lives here, in Conversation's contract, because the
 * chat is who first meets the text and Voice imports it (as it imports Conversation's other grammars).
 *
 * THE GRAMMAR
 *
 *   `<voice>words</voice>`      a spoken block: exactly those two tags, lower case, no attributes. It may run over several
 *                               lines and paragraphs and hold markdown (lists, bold, links, inline code); the words are read as
 *                               plain text: the markup goes, code blocks are not said, white space is folded to single spaces,
 *                               and a paragraph or list item that ends without a stop gets one.
 *   nothing between the tags    no line: the tags go, nothing is drawn or said.
 *   a tag inside code           text, never a line: a fenced block (``` or ~~~), an indented block, or an inline `code span`
 *                               is the reader's own example of the tag, so a reply that TEACHES the tag is not a spoken one.
 *   nested `<voice>`            one line: the first closing tag ends it and the inner opening tags are dropped.
 *   `</voice>` with no opening  text.
 *   unclosed `<voice>`          a block that starts a line runs to the end of the message: while the message is still arriving it
 *                               is `open` (drawn as it grows, never said); in a `final` message it is the spoken answer, said.
 *                               An unclosed tag in the middle of a sentence is text (a reply that mentions the tag).
 *
 * PURE AND TOTAL. Any string — empty, huge, half-typed, lone surrogates — returns pieces and never throws. Every scan is a
 * single left-to-right pass (the code spans are paired with a lookup table, not a rescan), so a message of a hundred
 * thousand backticks or open tags costs about what a message of words does. Nothing here keeps or logs the text.
 */

/** A stretch of the message that is not a spoken line. `start`/`end` are UTF-16 offsets of the source. */
export interface VoiceTextPiece {
  readonly kind: 'text';
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/**
 * One spoken line. `text` is the words (folded, never empty); `start`/`end` span the tags and the words in the source and
 * `contentStart` is where the words begin. `open` is true for a line that has no closing tag YET (the tail of a message
 * still streaming): it is drawn, never spoken.
 */
export interface VoiceLinePiece {
  readonly kind: 'voice';
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly contentStart: number;
  readonly open: boolean;
  /**
   * The block as it was WRITTEN (markdown, code included, nested opening tags dropped), present only when the block holds code (a
   * code block or an inline code span): the chat draws the line from it so code is shown exactly as written, while `text` stays
   * the plain words that are said.
   */
  readonly written?: string;
}

export type VoicePiece = VoiceTextPiece | VoiceLinePiece;

export const VOICE_OPEN_TAG = '<voice>';
export const VOICE_CLOSE_TAG = '</voice>';

interface Range {
  readonly start: number;
  readonly end: number;
}

const FENCE_LINE = /^ {0,3}(`{3,}|~{3,})/u;
const INDENTED_CODE_LINE = /^(?: {4}|\t)/u;

/** One line of the source: where it starts, where its text ends (before the newline) and the line itself. */
const linesOf = (source: string): readonly { readonly start: number; readonly end: number }[] => {
  const lines: { start: number; end: number }[] = [];
  let start = 0;
  while (start <= source.length) {
    const newline = source.indexOf('\n', start);
    const end = newline === -1 ? source.length : newline;
    lines.push({ start, end });
    if (newline === -1) break;
    start = newline + 1;
  }
  return lines;
};

/**
 * The fenced and indented code of the message, and the blank lines, as ranges. `blocks` are the ranges a spoken line may
 * never touch (code and fence lines); `paragraphs` are the runs of ordinary lines between them, each its own span for
 * inline code.
 */
const structureOf = (source: string): { readonly blocks: Range[]; readonly paragraphs: Range[] } => {
  const blocks: Range[] = [];
  const paragraphs: Range[] = [];
  let paragraphStart = -1;
  let paragraphEnd = -1;
  let fence: { readonly char: string; readonly length: number; readonly start: number } | null = null;
  let previousBlank = true;
  const endParagraph = (): void => {
    if (paragraphStart !== -1) paragraphs.push({ start: paragraphStart, end: paragraphEnd });
    paragraphStart = -1;
  };
  for (const { start, end } of linesOf(source)) {
    const line = source.slice(start, end);
    if (fence !== null) {
      // A closing fence: the same character, at least as long, nothing else on the line.
      const closing = FENCE_LINE.exec(line);
      const marker = closing?.[1] ?? '';
      if (marker.startsWith(fence.char) && marker.length >= fence.length && line.trim() === marker) {
        blocks.push({ start: fence.start, end });
        fence = null;
      }
      previousBlank = false;
      continue;
    }
    const opening = FENCE_LINE.exec(line);
    if (opening !== null) {
      endParagraph();
      const marker = opening[1] ?? '';
      // A backtick fence's info string may not hold a backtick (that is an inline span, not a fence).
      if (marker.startsWith('`') && line.slice(opening[0].length).includes('`')) {
        paragraphStart = paragraphStart === -1 ? start : paragraphStart;
        paragraphEnd = end;
        previousBlank = false;
        continue;
      }
      fence = { char: marker.charAt(0), length: marker.length, start };
      previousBlank = false;
      continue;
    }
    if (line.trim() === '') {
      endParagraph();
      previousBlank = true;
      continue;
    }
    // Indented code needs a blank line (or the start) before it: it cannot interrupt a paragraph.
    if (INDENTED_CODE_LINE.test(line) && (previousBlank || paragraphStart === -1)) {
      endParagraph();
      blocks.push({ start, end });
      previousBlank = false;
      continue;
    }
    if (paragraphStart === -1) paragraphStart = start;
    paragraphEnd = end;
    previousBlank = false;
  }
  // A fence the message ends inside is code to the end (and a line still arriving inside it is not a spoken one).
  if (fence !== null) blocks.push({ start: fence.start, end: source.length });
  endParagraph();
  return { blocks, paragraphs };
};

/** The inline code spans of one paragraph: backtick runs paired by length, linear (each run looks up its next twin). */
const codeSpansIn = (source: string, { start, end }: Range): Range[] => {
  const runs: { at: number; length: number }[] = [];
  for (let index = source.indexOf('`', start); index !== -1 && index < end; ) {
    let stop = index;
    while (stop < end && source.charCodeAt(stop) === 96) stop += 1;
    runs.push({ at: index, length: stop - index });
    index = source.indexOf('`', stop);
  }
  const twin = new Array<number>(runs.length).fill(-1);
  const nextOfLength = new Map<number, number>();
  for (let run = runs.length - 1; run >= 0; run -= 1) {
    const length = runs[run]?.length ?? 0;
    twin[run] = nextOfLength.get(length) ?? -1;
    nextOfLength.set(length, run);
  }
  const spans: Range[] = [];
  for (let run = 0; run < runs.length; ) {
    const closing = twin[run] ?? -1;
    const opener = runs[run];
    const closer = closing === -1 ? undefined : runs[closing];
    if (opener === undefined || closer === undefined) {
      run += 1;
      continue;
    }
    spans.push({ start: opener.at, end: closer.at + closer.length });
    run = closing + 1;
  }
  return spans;
};

/** Where code is: the ranges (sorted, not overlapping) no tag in them counts, and the whole code blocks among them. */
const protectedRanges = (source: string): { readonly code: Range[]; readonly blocks: Range[] } => {
  const { blocks, paragraphs } = structureOf(source);
  const spans = paragraphs.flatMap(paragraph => codeSpansIn(source, paragraph));
  return { code: [...blocks, ...spans].sort((left, right) => left.start - right.start), blocks };
};

const fold = (words: string): string => words.replace(/\s+/gu, ' ').trim();

const LEADING_MARK = /^(?:#{1,6}[ \t]+|>[ \t]?)+/u;
const LIST_MARK = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/u;
const LINK = /\[([^\]]{0,200})\]\([^)\s]{0,500}\)/gu;
const MARKUP = /\*+|__|~~|`+/gu;
const ENDS_A_SENTENCE = /[.!?…:;,]$/u;
/** An inline code span (a run of backticks to its twin) or a nested opening tag: the span is kept, the tag is not. */
const SPAN_OR_OPENER = /(`+)[^`]+?\1(?!`)|<voice>/gu;

/** A nested opening tag is dropped (the block is one line), but never one inside a code span: that is the reader's own example of it. */
const dropNestedOpeners = (line: string): string =>
  line.includes(VOICE_OPEN_TAG)
    ? line.replace(SPAN_OR_OPENER, found => (found === VOICE_OPEN_TAG ? ' ' : found))
    : line;

/** The range holding `at`, among ranges sorted and not overlapping (binary search: a message of many tags stays linear-ish). */
const rangeAt = (ranges: readonly Range[], at: number): Range | undefined => {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const range = ranges[middle];
    if (range === undefined) return undefined;
    if (at < range.start) high = middle - 1;
    else if (at >= range.end) low = middle + 1;
    else return range;
  }
  return undefined;
};

const PARTIAL_CLOSER = /<\/(?:v(?:o(?:i(?:c(?:e)?)?)?)?)?$/u;

/**
 * The words of a spoken block, as plain text. The block may hold paragraphs, lists, bold, links and inline code (the agent
 * wrote the answer as it would write it); none of that markup is said or shown. Code blocks are dropped, a paragraph or list
 * item that ends without a stop gets one (so the voice pauses), and the white space is folded. `open` strips a closing tag
 * still being typed.
 */
const wordsOf = (content: string, open: boolean): string => {
  const chunks: string[] = [];
  let current = '';
  const flush = (): void => {
    if (current !== '') chunks.push(current);
    current = '';
  };
  for (const raw of (open ? content.replace(PARTIAL_CLOSER, '') : content).split('\n')) {
    let line = dropNestedOpeners(raw).trim().replace(LEADING_MARK, '');
    if (line === '') {
      flush();
      continue;
    }
    if (LIST_MARK.test(line)) {
      flush();
      line = line.replace(LIST_MARK, '');
    }
    line = fold(line.replace(LINK, '$1').replace(MARKUP, ''));
    if (line !== '') current = current === '' ? line : `${current} ${line}`;
  }
  flush();
  return chunks
    .map((chunk, index) => (index < chunks.length - 1 && !ENDS_A_SENTENCE.test(chunk) ? `${chunk}.` : chunk))
    .join(' ');
};

/** A text piece of `source[start, end)`; `shift` is where `source` itself begins in the message (a piece cut out of a block). */
const textPiece = (source: string, start: number, end: number, shift = 0): VoiceTextPiece[] =>
  end > start ? [{ kind: 'text', text: source.slice(start, end), start: start + shift, end: end + shift }] : [];

/** `final`: the message is finished, so a block left open at its end is the spoken answer, not a line still arriving. */
export interface SplitOptions {
  readonly final?: boolean;
}

/**
 * The message cut into text and spoken lines, in order and covering the whole of it except the tags themselves and the
 * words of an empty line. Always a value, never a throw.
 */
export function splitVoice(source: string, options: SplitOptions = {}): readonly VoicePiece[] {
  try {
    const message = typeof source === 'string' ? source : '';
    if (!message.includes(VOICE_OPEN_TAG)) return textPiece(message, 0, message.length);
    const { code, blocks } = protectedRanges(message);
    // A cursor over the sorted ranges: `inCode(at)` moves forward only, so the whole walk is one pass.
    let cursor = 0;
    const codeAt = (at: number): Range | undefined => {
      while (cursor < code.length && (code[cursor]?.end ?? 0) <= at) cursor += 1;
      const range = code[cursor];
      return range !== undefined && range.start <= at ? range : undefined;
    };
    // The words of [from, to): code blocks inside it are cut out (a spoken block never says code). Blocks are walked forward only.
    let block = 0;
    let span = 0;
    const readBlock = (
      from: number,
      to: number,
      open: boolean,
    ): { readonly words: string; readonly written?: string } => {
      while (block < blocks.length && (blocks[block]?.end ?? 0) <= from) block += 1;
      // Any code in the block, a code block or an inline span: the line is then drawn as written, so the code is shown exactly.
      while (span < code.length && (code[span]?.end ?? 0) <= from) span += 1;
      const hasCode = (code[span]?.start ?? to) < to;
      let kept = '';
      let position = from;
      for (let index = block; index < blocks.length && (blocks[index]?.start ?? to) < to; index += 1) {
        const range = blocks[index];
        if (range === undefined) break;
        kept += `${message.slice(position, Math.max(position, range.start))}\n\n`;
        position = Math.max(position, range.end);
      }
      const words = wordsOf(kept + message.slice(Math.min(position, to), to), open);
      return hasCode ? { words, written: writtenBetween(from, to, open) } : { words };
    };
    // The block as written: its source, a nested opening tag dropped wherever it is not code, a closing tag still being typed cut.
    const writtenBetween = (from: number, to: number, open: boolean): string => {
      const source = open ? message.slice(from, to).replace(PARTIAL_CLOSER, '') : message.slice(from, to);
      let written = '';
      let copiedTo = 0;
      for (
        let found = source.indexOf(VOICE_OPEN_TAG);
        found !== -1;
        found = source.indexOf(VOICE_OPEN_TAG, found + 1)
      ) {
        if (found < copiedTo || rangeAt(code, from + found) !== undefined) continue;
        written += source.slice(copiedTo, found);
        copiedTo = found + VOICE_OPEN_TAG.length;
      }
      // Blank lines around it go, and the space after the tag on its own line; an indented line below the tag keeps its
      // indentation (an indented code block is code only because of it).
      return (written + source.slice(copiedTo))
        .replace(/^[ \t]+(?=\S)/u, '')
        .replace(/^(?:[ \t]*\n)+/u, '')
        .trimEnd();
    };
    // Where the message last has a blank line, and where its code last ends: whether the tail of a message is one paragraph of
    // prose is then a comparison, so a message of a hundred thousand open tags does not rescan its tail for each.
    let lastBreak = -1;
    for (const match of message.matchAll(/\n[ \t]*\n/gu)) lastBreak = match.index;
    const lastCodeEnd = code.at(-1)?.end ?? 0;
    const pieces: VoicePiece[] = [];
    let copied = 0;
    let at = 0;
    let noCloserFrom = Number.POSITIVE_INFINITY;
    while (at < message.length) {
      const open = message.indexOf(VOICE_OPEN_TAG, at);
      if (open === -1) break;
      const inCode = codeAt(open);
      if (inCode !== undefined) {
        at = inCode.end;
        continue;
      }
      const contentStart = open + VOICE_OPEN_TAG.length;
      // The closing tag: the first one outside code. The block may hold paragraphs, lists and code (the answer, as the agent wrote it).
      let close = contentStart >= noCloserFrom ? -1 : message.indexOf(VOICE_CLOSE_TAG, contentStart);
      for (let inside = close === -1 ? undefined : codeAt(close); inside !== undefined; inside = codeAt(close)) {
        close = message.indexOf(VOICE_CLOSE_TAG, inside.end);
        if (close === -1) break;
      }
      if (close === -1) {
        noCloserFrom = Math.min(noCloserFrom, contentStart);
        // Unclosed. An opener that starts a line (or ends the one paragraph that is arriving) is the spoken block, to the end of
        // the message: still arriving (drawn, never spoken) unless the message is `final`. Any other is text (a reply that
        // mentions the tag in a sentence).
        const lineStart = /(?:^|\n)[ \t]*$/u.test(message.slice(Math.max(0, open - 64), open));
        const arriving = lastBreak < contentStart && lastCodeEnd <= contentStart;
        if (!lineStart && !arriving) {
          at = contentStart;
          continue;
        }
        pieces.push(...textPiece(message, copied, open));
        const { words, written } = readBlock(contentStart, message.length, true);
        const done = options.final === true;
        if (words !== '') {
          pieces.push({
            kind: 'voice',
            text: words,
            start: open,
            end: message.length,
            contentStart,
            open: !done,
            ...(written === undefined ? {} : { written }),
          });
        } else if (written !== undefined) pieces.push(...textPiece(written, 0, written.length, contentStart));
        copied = message.length;
        break;
      }
      pieces.push(...textPiece(message, copied, open));
      const { words, written } = readBlock(contentStart, close, false);
      const end = close + VOICE_CLOSE_TAG.length;
      if (words !== '') {
        pieces.push({
          kind: 'voice',
          text: words,
          start: open,
          end,
          contentStart,
          open: false,
          ...(written === undefined ? {} : { written }),
        });
      } else if (written !== undefined) pieces.push(...textPiece(written, 0, written.length, contentStart));
      copied = end;
      at = end;
    }
    pieces.push(...textPiece(message, copied, message.length));
    return pieces.filter(piece => piece.kind === 'voice' || piece.text.trim() !== '');
  } catch {
    // A message the reader cannot make sense of is still a message: show it as it is, say none of it.
    return textPiece(typeof source === 'string' ? source : '', 0, typeof source === 'string' ? source.length : 0);
  }
}

/** The words the voice says: the closed lines of the message, in order. Empty when it has none (nothing is a spoken reply). */
export const spokenLines = (source: string, options: SplitOptions = {}): readonly VoiceLinePiece[] =>
  splitVoice(source, options).filter((piece): piece is VoiceLinePiece => piece.kind === 'voice' && !piece.open);
