/**
 * THE TEXT RULES OF A PANE REPLY DRAFT (`docs/reply-streaming.md`), pure.
 *
 * A harness whose transcript only gets a reply at its end paints it live in its TUI. Two parsers (Claude Code's and
 * Codex's) lift the reply block off that screen; what they share is here: re-joining the TUI's own hard wraps, the one
 * "has the transcript landed it" comparison, and the turn's reply count a draft id is built from.
 */

/** How many normalized characters of the front of a reply decide that a draft and a landed message are the same one. */
export const DRAFT_COVER_CHARS = 60;

/** A Markdown link or picture, or the front of one the text ends in: a TUI draws its words and not its address. */
const LINK = /!?\[([^\]\n]{0,400})\]\([^)\n]{0,2000}(?:\)|$)/gu;
/** A fence row: a TUI draws neither the marks nor the language after them. */
const FENCE_ROW = /^[ \t]*(?:```|~~~)[^`\n]*$/gmu;

/** `text` reduced to its lowercase letters and digits: what survives a TUI turning markdown into drawn text. */
export function normalizeForCover(text: string): string {
  return text
    .replaceAll(FENCE_ROW, '')
    .replaceAll(LINK, '$1')
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/gu, '');
}

/**
 * Whether the transcript's newest assistant text already holds this draft. Two cases, and no other:
 * the draft's normalized front has the whole {@link DRAFT_COVER_CHARS} characters and they open the transcript text, or the
 * whole normalized draft IS the whole normalized transcript text (a short reply that landed). A shorter front that merely
 * opens the landed text is a NEW block that starts the same way (`Let me` against `Let me check the file first.`), not
 * the landed one. A draft with nothing a person could read in it (no letter or digit yet) counts as covered: there is
 * nothing to show.
 */
export function draftIsCovered(draft: string, newestAssistantText: string | undefined): boolean {
  const whole = normalizeForCover(draft);
  if (whole === '') return true;
  if (newestAssistantText === undefined) return false;
  const landed = normalizeForCover(newestAssistantText);
  return (
    whole === landed || (whole.length >= DRAFT_COVER_CHARS && landed.startsWith(whole.slice(0, DRAFT_COVER_CHARS)))
  );
}

/** A record of a transcript, as far as the reply count needs it. */
export interface ReplyRecord {
  readonly at: string;
  readonly role: string;
  readonly text?: string | undefined;
}

/** Where a turn stands in its transcript: which turn it is, how many replies it holds, and the newest reply's words. */
export interface ReplyTurn {
  /** The instant of the turn's user message: stable while the turn runs. */
  readonly turn: string;
  /** How many assistant messages with words the turn holds. */
  readonly landed: number;
  readonly newest?: string | undefined;
  /** The newest replies the records hold, oldest first, of this turn and the ones before it ({@link REPLIES_KEPT} at most). */
  readonly recent?: readonly string[] | undefined;
}

/** How many of the newest replies a {@link ReplyTurn} keeps: more than land between two looks at a screen. */
const REPLIES_KEPT = 8;

/** The newest turn of `records` (oldest first): its start (the last user message with words) and the replies after it. */
export function replyTurnOf(records: readonly ReplyRecord[]): ReplyTurn | undefined {
  let start = -1;
  for (const [index, record] of records.entries())
    if (record.role === 'user' && (record.text ?? '').trim() !== '') start = index;
  const first = records[start];
  if (first === undefined) return undefined;
  let landed = 0;
  let newest: string | undefined;
  for (const record of records.slice(start + 1)) {
    if (record.role !== 'assistant' || (record.text ?? '').trim() === '') continue;
    landed += 1;
    newest = record.text;
  }
  const recent = records
    .flatMap(({ role, text = '' }) => (role === 'assistant' && text.trim() !== '' ? [text] : []))
    .slice(-REPLIES_KEPT);
  return { turn: first.at, landed, newest, ...(recent.length === 0 ? {} : { recent }) };
}

/** What a look at a ferret's screen was under: which draft id, and whether its words were a new reply's. */
export interface ScreenLook {
  readonly id: string;
  readonly fresh: boolean;
}

/**
 * One look at the screen, beside the look before it. THE SCREEN MAY BE OLDER THAN THE TRANSCRIPT: replies can land
 * after it was painted, and then an old reply, or the half of one, stands on it while the id already names the next. So
 * under a new id the words are `fresh` only once they are neither one of the newest landed replies
 * ({@link draftIsCovered}) nor the beginning of one, and from then on until the id changes. A new reply that opens like
 * one of them waits for its first word that differs; one that repeats it shows when it lands.
 */
export function lookAtScreen(text: string, turn: ReplyTurn, before: ScreenLook | undefined): ScreenLook {
  const id = `${turn.turn}:${turn.landed}`;
  if (before?.id === id && before.fresh) return before;
  const words = normalizeForCover(text);
  const late = (turn.recent ?? []).some(
    reply => draftIsCovered(text, reply) || normalizeForCover(reply).startsWith(words),
  );
  return { id, fresh: !late };
}

/** Whether one character takes two terminal cells (CJK, full-width forms, most emoji). */
function isWide(code: number): boolean {
  return (
    (code >= 0x1100 && code <= 0x115f) ||
    (code >= 0x2e80 && code <= 0xa4cf) ||
    (code >= 0xac00 && code <= 0xd7a3) ||
    (code >= 0xf900 && code <= 0xfaff) ||
    (code >= 0xfe30 && code <= 0xfe6f) ||
    (code >= 0xff00 && code <= 0xff60) ||
    (code >= 0xffe0 && code <= 0xffe6) ||
    (code >= 0x1f300 && code <= 0x1f64f) ||
    (code >= 0x1f900 && code <= 0x1f9ff) ||
    (code >= 0x20000 && code <= 0x3fffd)
  );
}

/** How many terminal cells `text` takes: combining marks and zero-width characters none, wide characters two. */
export function cellWidth(text: string): number {
  let width = 0;
  for (const character of text) {
    const code = character.codePointAt(0) as number;
    if (code < 0x20 || (code >= 0x300 && code <= 0x36f) || (code >= 0x200b && code <= 0x200f)) continue;
    width += isWide(code) ? 2 : 1;
  }
  return width;
}

/** A line a paragraph never continues into: a list item, heading, quote, table row or fence. */
const BLOCK_START = /^\s*(?:[-*+•◦▪‣]\s|\d{1,3}[.)]\s|#{1,6}\s|>|\||```|~~~)/u;

/** The widest a drawn line can be: the pane's width. Past it a word would not have fitted, so the TUI wrapped it. */
export interface WrapShape {
  /** The pane's columns. */
  readonly columns: number;
  /** How many columns the TUI indents a reply block by (already cut from the lines handed in). */
  readonly indent: number;
}

/**
 * Re-joins the TUI's own hard wraps into paragraphs. `lines` are a reply block's rows with the block's indent cut. A row
 * joins the one above only where the TUI HAD to wrap: the row above, plus a space and this row's first word, would not
 * have fitted the pane. So a short row (a list item, a code line, a heading) stays a row, and a blank row stays a
 * paragraph break. Trailing space goes, runs of blank rows become one, and the ends are trimmed.
 */
export function rejoinWraps(lines: readonly string[], shape: WrapShape): string {
  const out: string[] = [];
  /** The drawn width of the row `out`'s last line was built from, or `undefined` when that line cannot be continued. */
  let drawn: number | undefined;
  for (const line of lines) {
    const row = line.trimEnd();
    if (row.trim() === '') {
      if (out.length > 0 && out.at(-1) !== '') out.push('');
      drawn = undefined;
      continue;
    }
    const first = row.trim().split(/\s+/u)[0] as string;
    const wrapped = drawn !== undefined && !BLOCK_START.test(row) && drawn + 1 + cellWidth(first) > shape.columns;
    if (wrapped) out[out.length - 1] = `${out.at(-1) as string} ${row.trim()}`;
    else out.push(row);
    drawn = shape.indent + cellWidth(row);
  }
  while (out.at(-1) === '') out.pop();
  return out.join('\n');
}
