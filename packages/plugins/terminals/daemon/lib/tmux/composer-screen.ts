/**
 * Reading WHAT a harness's composer holds, rather than whether some text appears somewhere on screen.
 *
 * The first proof of delivery counted a payload's characters across the WHOLE visible frame. That
 * reads every line a TUI draws — the scrollback above the prompt, the footer, and the composer's own
 * dimmed placeholder — as if it were the composer, and Codex rotates placeholders such as
 * `Ask Codex to do anything` (which contains `hi`) and `Run /review on my current changes` (which
 * contains `review`). Typing `hi` there REMOVES one `hi` and adds one, so the count did not move,
 * the daemon decided nothing had landed, cleared and retyped three times, and gave up with the text
 * left typed in the composer — a message the person saw as "Enter did not work". The same whole-frame
 * read then reported a message as still held for as long as its words were anywhere on screen, so the
 * row sat on "Sending" or "Queued" until a two-hour ceiling.
 *
 * Measured on Codex 0.145.0, 0.156.1 and 0.163.0 (fixtures under `tests/fixtures/composer/`):
 *
 *   * The composer is the LAST prompt-glyph line (`›`), plus the indented lines a multi-line draft
 *     wraps onto, up to the first blank row. A Claude composer is the same shape with `❯` or `>`.
 *   * An empty composer draws its placeholder on that line with the cursor parked at the START of
 *     it. Typed text moves the cursor past itself, so the cursor — not the words — tells the two apart.
 *   * Text submitted while a turn runs leaves the composer for a pending block directly above it:
 *     `• Messages to be submitted after next tool call` / `• Queued follow-up inputs`, each entry a
 *     `↳ <text>` line.
 *
 * Measured on Claude Code 2.1.281 (the live captures under `tests/fixtures/composer/claude-*`):
 *
 *   * Text submitted mid-turn is drawn ABOVE the spinner, each message a `❯ <text>` line with its
 *     wrapped rows indented two columns, and the block closed by `  ctrl+x ctrl+s to send now`.
 *   * The composer then shows `Press up to edit queued messages`. That is a placeholder, whatever
 *     the cursor says: read as input, it made every later send refuse over "a draft" nobody typed.
 *   * Claude no longer writes a transcript `queue-operation` record for text typed into its queue,
 *     so this block is the ONLY proof a held message has. Missing it called the message lost, and
 *     the daemon typed it again — four copies in one queue, and the sender told it never arrived.
 *   * A named session (`claude -n`) draws its name inside the rule ABOVE the composer
 *     (`──── [Aime] MXO OCI Upgrading ─`). Nothing here reads that rule, so the title changes nothing.
 *   * An empty idle composer suggests something to type, `Try "edit <filepath> to..."`, with the
 *     cursor at its first column. That wording is a placeholder even when tmux reports no cursor.
 *   * After a turn Claude also suggests the person's NEXT prompt as dim ghost text (SGR 2, seen with
 *     `capture-pane -e`): `❯ ok` in a soak, `❯ go ahead with all three` on the owner's Mac
 *     (`claude-2.1.281-mac-draft-autocompact`, cursor `2|17`). Any words at all, with the cursor at
 *     the first column — which is why the cursor, not a list of wordings, decides. The status lines
 *     under the composer (a right-aligned `2% until auto-compact`) change nothing.
 *   * `C-u` erases back to the start of the WRAPPED ROW the cursor is on, not the whole message:
 *     a pointer wrapped over three rows loses only its last one. A "clear and retype" therefore
 *     leaves a clipped copy behind and appends a whole new one — the pile of six pointers on one
 *     person's draft, one of them cut at `This is your `.
 *
 *   * The cursor is not proof, though: a person who typed the ghost's very words and pressed Home parks it
 *     in the same place (`2|27` on `❯ plain typed words`, measured). The harnesses draw the difference
 *     themselves — every placeholder is SGR 2 (dim) and typed text never is — so when the composer's
 *     rows were also captured with attributes (`composer-ink.ts`) that INK decides, and the cursor and
 *     the wording above are the fallback for a capture that has none.
 *
 * Every function here is pure; the cursor comes from tmux beside the capture.
 */

import { isMenuRow } from '@ferretry/std/claude-box';
import { composerTransport, lonePasteOf, PASTE_PLACEHOLDER_PATTERN } from './composer.ts';
import { readTallBox, tallTailEndsPayload } from './tall-box.ts';
import type { ComposerInk } from './composer-ink.ts';
import { paneShowsCommandPanel } from './harness-dialog.ts';
import { paneShowsQuestionForm, paneShowsStartupWait } from './pane.ts';

/**
 * What tmux says beside a capture about the composer: where the cursor is, in the visible frame's own
 * coordinates, and — when the composer's rows were captured with attributes — how they are inked.
 */
export interface ComposerCursor {
  /** The registered harness's own reading; null refuses a legacy fallback. */
  readonly reading?: ComposerReading | null;
  readonly x?: number | undefined;
  readonly y?: number | undefined;
  /** Whether the composer's glyphs are all dim (a placeholder) or not (input). Decides over the cursor. */
  readonly ink?: ComposerInk | undefined;
}

/** What the composer line(s) show. */
export interface ComposerReading {
  /** The composer's text with the prompt glyph and wrap indentation removed, lines joined by `\n`. */
  readonly text: string;
  /**
   * True when what is drawn is the harness's placeholder, not input. When the composer's ink was read
   * (`cursor.ink`) that decides: all dim is a placeholder, anything else is typed. Without it, the
   * composer is one line and the cursor sits at its first column. False only when the ink or the cursor
   * proves the text is typed. `undefined` when tmux gave neither, which proves nothing.
   */
  readonly placeholder: boolean | undefined;
  /** True when the composer holds a collapsed paste (`[Pasted Content …]`) rather than characters. */
  readonly pasted: boolean;
}

const PROMPT_LINE = /^\s*[│|]?\s*([>›❯»])(?:[\s ](.*))?$/u;
/** Box and rule rows that close a boxed composer. */
const CLOSER = /^\s*(?:[╰└]|[─━]{3,})/u;
const BORDER = /\s*[│|]\s*$/u;
/**
 * A BOXED prompt row: the frame sign stands before the glyph (`│ > hello │`). Only then is a `│` or `|` at the start or the
 * end of a row the box's frame; in an unboxed composer (Claude's, between two rules) it is the person's own text, so a
 * message that ends a row in `|`, or a wrapped row that starts with one, or a table row, reads back exactly as typed.
 */
const BOXED_PROMPT = /^\s*[│|]\s*[>›❯»]/u;
/** The first column a typed character occupies, relative to the glyph's column. */
const GLYPH_GAP = 2;

/** How far above the composer a pending block may start. */
const PENDING_WINDOW_LINES = 25;
const PENDING_ENTRY = /^\s*↳\s?(.*)$/u;
const PENDING_HEADER = /^\s*[•◦]\s*(?:messages to be submitted|queued follow-up)/iu;
const PENDING_HINT = /edit (?:the )?last queued message/iu;
const PENDING_MORE = /^\s*(?:\+\s*\d+\s+more|\d+\s+more\s+(?:messages|inputs))\s*$/iu;

/** Claude's empty composer while messages wait in its queue. Never input, whatever the cursor says. */
const CLAUDE_QUEUED_PLACEHOLDER = /^press\s+up\s+to\s+edit\s+queued\s+messages?$/iu;
/** Claude's empty idle composer, suggesting a prompt. A placeholder by its wording when no cursor says. */
const CLAUDE_SUGGESTION_PLACEHOLDER = /^try\s+"[^"\n]*"$/iu;
/** The line that closes Claude's queued block, directly under its last message. */
const CLAUDE_QUEUE_HINT = /^\s*ctrl\+x\s+ctrl\+s\s+to\s+send\s+now\s*$/iu;
/** How far above the composer the hint may sit: the spinner, its tip and a todo list lie between. */
const CLAUDE_HINT_WINDOW_LINES = 40;
/** One queued message's first row, flush left. History drawn by the assistant starts with `⏺`. */
const CLAUDE_QUEUE_ENTRY = /^[❯>](?:[\s ](.*))?$/u;
/** A queued message's wrapped rows, and the blank rows between its paragraphs and between messages. */
const CLAUDE_QUEUE_CONTINUATION = /^\s{2,}\S/u;

/** The rows a composer occupies in a frame, `first` to `last` inclusive. */
export interface ComposerRows {
  readonly first: number;
  readonly last: number;
}

/** A rule drawn flush left, the way Claude draws the rules above and below its composer. */
const FLUSH_RULE = /^[─━]{3,}/u;
/** A Claude prompt line: the glyph in the first column. */
const FLUSH_PROMPT = /^[❯>](?:[\s ].*)?$/u;

function lineIndexOfComposer(lines: readonly string[]): number | undefined {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index] as string;
    if (PROMPT_LINE.test(line) && !isMenuRow(lines, index)) return promptRowOfRuledDraft(lines, index);
  }
  return undefined;
}

/**
 * The prompt row of the Claude draft that the prompt-shaped row at `at` belongs to, or `at` itself.
 *
 * Claude draws a draft's wrapped and later lines indented under the prompt glyph, so a body line that
 * itself starts with `>` (a quotation) is drawn `  > …` and looks like a prompt. Inside a composer that
 * a flush-left rule opens, the prompt line is the row right under that rule and every indented
 * prompt-shaped row below it is a continuation. The bottom-most prompt-shaped row used to win, so a
 * daemon's own quoted message was read as its tail and was never seen as its own (B187).
 */
function promptRowOfRuledDraft(lines: readonly string[], at: number): number {
  if (!CLAUDE_QUEUE_CONTINUATION.test(lines[at] as string)) return at;
  for (let index = at - 1; index >= 1; index -= 1) {
    const line = lines[index] as string;
    if (FLUSH_RULE.test(line)) return composerAboveRule(lines, index) ?? at;
    if (FLUSH_PROMPT.test(line)) return FLUSH_RULE.test(lines[index - 1] as string) ? index : at;
    if (line.trim() !== '' && !CLAUDE_QUEUE_CONTINUATION.test(line)) return at;
  }
  return at;
}

/**
 * The prompt row of the flush-left composer a rule at `rule` CLOSES, or `undefined` when it closes none.
 *
 * Claude draws its slash menu (typing `/compact`) UNDER the composer's closing rule, one row per command with the
 * highlighted one marked `  ❯ /compact   Free up context…`. That row is prompt-shaped, indented and the bottom-most, so
 * it was read as the composer: the text read `/compact   Free up context by summarizing the …`, the cursor sat above
 * it, the landing proof failed, Enter was never pressed and the command stayed typed behind an open menu (Claude Code
 * 2.1.353, measured on a real pane). The composer is the flush-left prompt row between two flush rules, so an indented
 * prompt-shaped row BELOW a closing rule is a menu row, never the composer.
 */
function composerAboveRule(lines: readonly string[], rule: number): number | undefined {
  for (let index = rule - 1; index >= 1; index -= 1) {
    const line = lines[index] as string;
    if (FLUSH_PROMPT.test(line)) return FLUSH_RULE.test(lines[index - 1] as string) ? index : undefined;
    if (line.trim() !== '' && !CLAUDE_QUEUE_CONTINUATION.test(line)) return undefined;
  }
  return undefined;
}

/**
 * Where the composer ends: the indented rows under its prompt line, up to the first blank row or box
 * closer — or, for a Claude composer that its rule closes, up to that rule, blank rows and all.
 */
function lastLineOfComposer(lines: readonly string[], at: number): number {
  const ruled = ruledEnd(lines, at);
  if (ruled !== undefined) return ruled;
  let end = at;
  for (let index = at + 1; index < lines.length; index += 1) {
    const line = lines[index] as string;
    if (line.trim() === '' || CLOSER.test(line)) break;
    end = index;
  }
  return end;
}

/**
 * The last drawn row of a Claude draft that runs to the rule closing its composer, or `undefined`
 * when the rows under the prompt are not that shape.
 *
 * Claude draws a draft's blank lines as blank rows INSIDE its composer, between the two rules. A Warden
 * notice is three paragraphs, so the composer used to end at its first blank row: the cursor, parked
 * at the end of the third paragraph, then sat below the composer, the reading proved neither a
 * placeholder nor input, and the composer read `unreadable`. A notice the pane never submitted
 * therefore refused every later send as "could not be read" — the owner's own message included — and
 * the landing proof for that same notice could not see it either, so it was never submitted.
 *
 * Only `❯`/`>` composers qualify, and only when every row before the rule is blank or an indented
 * continuation: Codex (`›`) draws no rule under its composer, and its footer is not a draft.
 */
function ruledEnd(lines: readonly string[], at: number): number | undefined {
  const glyph = PROMPT_LINE.exec(lines[at] as string)?.[1];
  if (glyph !== '❯' && glyph !== '>') return undefined;
  let end = at;
  for (let index = at + 1; index < lines.length; index += 1) {
    const line = lines[index] as string;
    // Only a flush-left rule closes the draft: an indented `└` or `───` is a row of the message.
    if (FLUSH_RULE.test(line)) return end;
    if (line.trim() === '') continue;
    if (!CLAUDE_QUEUE_CONTINUATION.test(line)) return undefined;
    end = index;
  }
  return undefined;
}

/**
 * The composer's last row, carried down to the cursor when the cursor proves the draft runs further.
 *
 * Codex draws no rule under its composer, so a draft with blank lines in it — a ferret's message is an
 * envelope line, a blank row and its paragraphs — ended at its first blank row there, and the cursor,
 * parked at the end of the last paragraph, sat outside it. The landing proof could not see the message,
 * nothing pressed Enter or Tab, and it sat in the box under "tab to queue message" while every later
 * send waited behind it as a draft (measured on Codex 0.156.1, 2026-10-30). The cursor is in the
 * composer, so every row up to it that is blank or an indented continuation is the composer too; a
 * row that is neither, or a rule, means the cursor is somewhere else and nothing is carried.
 */
function reachingCursor(lines: readonly string[], at: number, end: number, cursor: ComposerCursor): number {
  const row = cursor.y;
  if (row === undefined || row <= end + 1 || row >= lines.length) return end;
  for (let index = end + 1; index <= row; index += 1) {
    const line = lines[index] as string;
    if (CLOSER.test(line)) return end;
    if (line.trim() !== '' && !CLAUDE_QUEUE_CONTINUATION.test(line)) return end;
  }
  let last = row;
  while (last > at && (lines[last] as string).trim() === '') last -= 1;
  return last;
}

/**
 * The rows the composer occupies, or `undefined` when the frame has no prompt line at all — the rows
 * an attributed capture must cover for `composerInk` to describe them.
 */
export function composerRows(visible: string): ComposerRows | undefined {
  const lines = visible.replaceAll('\r\n', '\n').split('\n');
  const at = lineIndexOfComposer(lines);
  return at === undefined ? undefined : { first: at, last: lastLineOfComposer(lines, at) };
}

/**
 * The composer as drawn, or `undefined` when the frame has no prompt line at all.
 *
 * Continuation rows are the indented lines below the prompt line up to the first blank row or box
 * closer — which is also where Codex's footer begins, one blank row below the composer.
 */
export function readComposer(visible: string, cursor: ComposerCursor = {}): ComposerReading | undefined {
  if (cursor.reading !== undefined) return cursor.reading ?? undefined;
  // A box folded into `↑ N more` has no prompt row to read; what stands above it may be an older message of the conversation.
  if (readTallBox(visible) !== undefined) return undefined;
  const lines = visible.replaceAll('\r\n', '\n').split('\n');
  const at = lineIndexOfComposer(lines);
  if (at === undefined) return undefined;
  const prompt = lines[at] as string;
  const match = PROMPT_LINE.exec(prompt) as RegExpExecArray;
  const end = reachingCursor(lines, at, lastLineOfComposer(lines, at), cursor);
  const boxed = BOXED_PROMPT.test(prompt);
  // The first row's opening sign stands BEFORE the glyph (the prompt pattern took it), so only its closing sign is left to
  // take off: a `|` the person typed first (`│ > | grep x │`) is theirs. A later row has both signs.
  const first = ((boxed ? (match[2] ?? '').replace(BORDER, '') : match[2]) ?? '').trim();
  const unframed = (row: string): string => (boxed ? row.replace(/^\s*[│|]?/u, '').replace(BORDER, '') : row).trim();
  const parts = [first];
  for (let index = at + 1; index <= end; index += 1) parts.push(unframed(lines[index] as string));
  const text = parts.join('\n').trim();
  const pasted = new RegExp(PASTE_PLACEHOLDER_PATTERN, 'iu').test(text);
  return { text, placeholder: placeholderOf(prompt, match, at, end, text, cursor), pasted };
}

function placeholderOf(
  prompt: string,
  match: RegExpExecArray,
  at: number,
  end: number,
  text: string,
  cursor: ComposerCursor,
): boolean | undefined {
  if (text === '') return false;
  // The ink is the harness's own statement of what it drew, so it outranks everything inferred below.
  if (cursor.ink !== undefined) return cursor.ink === 'dim';
  if (end === at && CLAUDE_QUEUED_PLACEHOLDER.test(text)) return true;
  // One row past the draft is still the composer: a draft ending in a newline — which is what a
  // swallowed Enter leaves — parks the cursor on the blank row it opened.
  if (cursor.x === undefined || cursor.y === undefined || cursor.y < at || cursor.y > end + 1)
    // With no cursor to ask, only a harness's own placeholder wording proves nobody typed it.
    return end === at && CLAUDE_SUGGESTION_PLACEHOLDER.test(text) ? true : undefined;
  const firstColumn = prompt.indexOf(match[1] as string) + GLYPH_GAP;
  return end === at && cursor.y === at && cursor.x <= firstColumn;
}

/** The composer's input, or `''` when it is empty or showing its placeholder. */
export function composerInput(reading: ComposerReading | undefined): string {
  return reading === undefined || reading.placeholder === true ? '' : reading.text;
}

/**
 * What a harness shows waiting in its own queue, and whether that is ALL of it.
 *
 * `complete` is false when the frame cannot show the whole queue — Claude's block runs off the top
 * of the pane, or its composer says messages are queued and no block could be read. A payload FOUND
 * in `entries` is held either way; one NOT found is absent only when `complete` is true.
 */
export interface HarnessQueue {
  readonly entries: readonly string[];
  readonly complete: boolean;
  /**
   * The rows of a queued message whose first row is above the top of the frame, when the block runs
   * off it: a message too long for a short pane loses its head and keeps its tail on screen.
   */
  readonly cutOff?: string;
}

/** The messages a harness shows as waiting in its own queue: Codex's pending block, then Claude's. */
export function readPendingInputs(visible: string): readonly string[] {
  return readHarnessQueue(visible).entries;
}

/** Both harnesses' queues as one reading. Neither shape can be mistaken for the other's. */
export function readHarnessQueue(visible: string): HarnessQueue {
  const lines = visible.replaceAll('\r\n', '\n').split('\n');
  const at = lineIndexOfComposer(lines);
  const claude = readClaudeQueue(lines, at);
  const codex = readCodexPending(lines, at ?? lines.length);
  return {
    entries: [...codex.entries, ...claude.entries],
    complete: codex.complete && claude.complete,
    ...(claude.cutOff === undefined ? {} : { cutOff: claude.cutOff }),
  };
}

/**
 * Codex's pending block, directly above the composer.
 *
 * Only a block contiguous with the composer is read — blank rows, headers, `↳` entries, their wrapped
 * continuation rows and the edit hint — so an arrow that scrolled up with the conversation is history,
 * not a queue.
 */
function readCodexPending(lines: readonly string[], at: number): HarnessQueue {
  const entries: string[][] = [];
  let continuation: string[] = [];
  const floor = Math.max(0, at - PENDING_WINDOW_LINES);
  let shortened = false;
  let header = false;
  let openBlock = false;
  let index = at - 1;
  for (; index >= floor; index -= 1) {
    const line = lines[index] as string;
    const entry = PENDING_ENTRY.exec(line);
    if (entry !== null) {
      openBlock = true;
      entries.unshift([(entry[1] ?? '').trim(), ...continuation]);
      continuation = [];
      continue;
    }
    if (PENDING_MORE.test(line)) {
      shortened = true;
      continuation = [];
      continue;
    }
    if (PENDING_HEADER.test(line)) {
      header = true;
      openBlock = false;
      continuation = [];
      continue;
    }
    if (line.trim() === '' || PENDING_HINT.test(line)) {
      continuation = [];
      continue;
    }
    // A wrapped entry continues on rows indented past its arrow; anything else ends the block.
    if (/^\s{4,}\S/u.test(line)) {
      openBlock = true;
      continuation.unshift(line.trim());
      continue;
    }
    break;
  }
  const queue = shortened || entries.length > 0 || header || (index < floor && continuation.length > 0);
  return {
    entries: entries.map(parts => parts.join(' ')),
    complete: !queue || (!shortened && (!openBlock || index >= floor)),
  };
}

/**
 * Claude's queued block: the `❯` messages directly above its `ctrl+x ctrl+s to send now` hint.
 *
 * Anchored to the hint, never to a `❯` line on its own, because the conversation above draws the
 * person's past prompts with the same glyph. Read upward from the hint through each message's
 * indented rows until a flush-left line that is not a queued message — the assistant's `⏺` output.
 * Reaching the top of the frame first means more of the queue may sit above it, so the reading is
 * incomplete; so is a composer that says messages are queued while no hint can be found.
 */
function readClaudeQueue(lines: readonly string[], at: number | undefined): HarnessQueue {
  const hint = claudeQueueHint(lines, at);
  if (hint === undefined) {
    const composer = at === undefined ? '' : (PROMPT_LINE.exec(lines[at] as string)?.[2] ?? '').trim();
    return { entries: [], complete: !CLAUDE_QUEUED_PLACEHOLDER.test(composer) };
  }
  const entries: string[] = [];
  let body: string[] = [];
  let index = hint - 1;
  for (; index >= 0; index -= 1) {
    const line = lines[index] as string;
    const entry = CLAUDE_QUEUE_ENTRY.exec(line);
    if (entry !== null) {
      entries.unshift([(entry[1] ?? '').trim(), ...body].join(' ').trim());
      body = [];
      continue;
    }
    if (line.trim() === '' || CLAUDE_QUEUE_CONTINUATION.test(line)) {
      body.unshift(line.trim());
      continue;
    }
    break;
  }
  if (index >= 0) return { entries, complete: true };
  const cutOff = body.filter(row => row !== '').join(' ');
  return { entries, complete: false, ...(cutOff === '' ? {} : { cutOff }) };
}

function claudeQueueHint(lines: readonly string[], at: number | undefined): number | undefined {
  const from = (at ?? lines.length) - 1;
  const floor = Math.max(0, from - CLAUDE_HINT_WINDOW_LINES);
  for (let index = from; index >= floor; index -= 1) if (CLAUDE_QUEUE_HINT.test(lines[index] as string)) return index;
  return undefined;
}

/**
 * Claude's queue draws a message without its fence rows: a payload's lone ``` line is absent from the
 * rows it shows (measured, 2.1.281), so fences are dropped from both sides before they are compared.
 */
function squeezed(value: string): string {
  return value.normalize('NFC').replaceAll('```', '').replace(/\s+/gu, '');
}

/** Below this length a clipped entry proves nothing: `ok…` is the start of too many messages. */
const CLIPPED_MATCH_MIN = 12;

/**
 * Whether one drawn entry IS this payload — equal once whitespace is ignored, because a TUI re-wraps
 * text wherever it likes. A long entry the harness clipped with `…` matches the payload it begins.
 */
export function showsPayload(drawn: string, text: string): boolean {
  const shown = squeezed(drawn);
  const wanted = squeezed(text);
  if (wanted === '' || shown === '') return false;
  if (shown === wanted) return true;
  if (!shown.endsWith('…')) return false;
  const prefix = shown.slice(0, -1);
  return prefix.length >= CLIPPED_MATCH_MIN && wanted.startsWith(prefix);
}

/**
 * Whether rows drawn from the middle of a message are the END of this payload — the part of a queued
 * message a short pane still shows once its head has scrolled off. Too short a tail proves nothing.
 */
function endsPayload(tail: string, text: string): boolean {
  const shown = squeezed(tail);
  return shown.length >= CLIPPED_MATCH_MIN && squeezed(text).endsWith(shown);
}

/**
 * Whether the composer's text holds this payload ANYWHERE — alone, or typed beside text that is not
 * this send's: a person's draft it was appended to, or another copy of itself.
 *
 * Exact equality answered "not in the composer" for a pointer sitting after a person's draft, and
 * "not in the composer" is what licenses typing it again. A payload too short to be told from a word
 * of somebody's draft is held only when it is all the composer shows.
 */
export function composerContains(composer: string, text: string): boolean {
  if (showsPayload(composer, text)) return true;
  const wanted = squeezed(text);
  return wanted.length >= CLIPPED_MATCH_MIN && squeezed(composer).includes(wanted);
}

/**
 * Whether a frame's composer, READABLY, holds text beside or instead of the payload the fill just typed — so
 * an Enter now would submit somebody else's words with it (B144). The payload itself, re-wrapped or clipped,
 * or for a paste its lone placeholder with a count that agrees with it (`lonePasteOf`), is ours; anything
 * else — a person who typed beside it, or replaced our paste with their own — is not. A composer that cannot
 * be read, an empty one, or a placeholder says nothing here: those keep the delivery's own proof.
 */
export function composerHoldsOtherText(visible: string, cursor: ComposerCursor, text: string): boolean {
  // A folded box that does not end in exactly this payload holds somebody else's words, or ours with theirs after it.
  if (readTallBox(visible) !== undefined) return !tallTailEndsPayload(visible, text);
  const input = composerInput(readComposer(visible, cursor));
  if (input === '') return false;
  if (showsPayload(input, text)) return false;
  return !(composerTransport(text) === 'paste' && lonePasteOf(input, text));
}

/** Where a frame shows a payload being held, if anywhere. */
export type HeldAt = 'composer' | 'queue';

/**
 * Where the pane is holding `text`: typed in the composer, or waiting in the harness's own queue.
 *
 * `paste` says the payload travelled as a bracketed paste, which a harness may draw as a placeholder;
 * then a placeholder in the composer is how it shows, and its characters never are.
 */
export function heldAt(visible: string, cursor: ComposerCursor, text: string, paste: boolean): HeldAt | undefined {
  const hold = paneHoldOf(visible, cursor, text, paste);
  return hold === 'composer' || hold === 'queue' ? hold : undefined;
}

/**
 * What a frame proves about `text`: held in the composer or the queue, `absent` from both, or
 * `unknown` — not found, but the harness's queue runs past what the frame shows, so it may be there.
 * Only `absent` may ever lead to typing the payload again.
 */
export type PaneHold = HeldAt | 'absent' | 'unknown';

export function paneHoldOf(visible: string, cursor: ComposerCursor, text: string, paste: boolean): PaneHold {
  if (tallTailEndsPayload(visible, text)) return 'composer';
  // A folded box that is not exactly ours (a person's word beside it, a width we did not count) holds SOMETHING: it is never
  // "absent", and only `absent` may lead to typing the payload again.
  if (readTallBox(visible) !== undefined) return 'unknown';
  // A command's panel stands where the box was: what it hides cannot be said, and the command echoed above it is no draft.
  if (paneShowsCommandPanel(visible)) return 'unknown';
  const composer = readComposer(visible, cursor);
  if (composer !== undefined && composer.placeholder !== true) {
    // Under Codex's `Waiting for startup` line the drawn text is held by the HARNESS, which has taken it and
    // will send it when startup ends — its queue in effect, not an unsent composer that a nudge could key.
    // The same holds above an open structured-question form: Claude draws its queued message there as `❯ text`, and
    // submits it when the form closes, so it is never read as typed-and-unsent.
    const harnessHolds = paneShowsStartupWait(visible) || paneShowsQuestionForm(visible) !== undefined;
    if (composerContains(composer.text, text)) return harnessHolds ? 'queue' : 'composer';
    if (paste && composer.pasted) return harnessHolds ? 'queue' : 'composer';
  }
  const queue = readHarnessQueue(visible);
  if (queue.entries.some(entry => showsPayload(entry, text))) return 'queue';
  if (queue.cutOff !== undefined && endsPayload(queue.cutOff, text)) return 'queue';
  return queue.complete ? 'absent' : 'unknown';
}

/**
 * A slash-menu row Claude draws UNDER the composer's closing rule: indented, the lit row marked `❯`, then the command's name and,
 * when another of its names was typed, that one in brackets (`/usage (cost)` under a typed `/cost`).
 */
const MENU_LIT_ROW = /^[^\S\n]+[❯>][\s ]+(\/\S+)(?: \(([^()\s]+)\))?/u;
/** How many rows under the closing rule the menu may be read from. */
const MENU_WINDOW_LINES = 12;

/**
 * The name of the row LIT in an open slash menu (`/compact`), or `undefined` when no menu is open under the composer.
 *
 * Claude draws the menu under the closing rule of its composer, one row per command, the lit one marked `❯`. Enter
 * RUNS THE LIT ROW, not the words that were typed (a half-typed `/cl` with `/clear` lit runs `/clear`).
 */
export function litSlashMenuRow(visible: string): string | undefined {
  return litSlashMenuNames(visible)?.[0];
}

/** Every name the lit row of an open slash menu goes by, the one Claude lists it under first; `undefined` when none is open. */
function litSlashMenuNames(visible: string): readonly [string, ...string[]] | undefined {
  const rows = composerRows(visible);
  if (rows === undefined) return undefined;
  const lines = visible.replaceAll('\r\n', '\n').split('\n');
  for (let index = rows.last + 1; index < lines.length; index += 1) {
    if (!FLUSH_RULE.test(lines[index] as string)) continue;
    for (const line of lines.slice(index + 1, index + 1 + MENU_WINDOW_LINES)) {
      const [, lit, alias] = MENU_LIT_ROW.exec(line) ?? [];
      if (lit !== undefined) return alias === undefined ? [lit] : [lit, `/${alias}`];
    }
    return undefined;
  }
  return undefined;
}

/**
 * The lit row of an open slash menu when pressing Enter would run a DIFFERENT command than the one `text` writes, else
 * `undefined`. Enter is safe only when a name of the lit row is exactly the command written (its first word: `/compact`,
 * `/model opus` with `/model` lit, `/cost` with `/usage (cost)` lit, which is the same command); a half word (`/cl`, `/comp`), a bare `/` or another name leaves the text unsent.
 * Only text that starts with `/` can be a command; a menu of another kind (`@file`) is not read here.
 */
export function slashMenuOtherCommand(visible: string, text: string): string | undefined {
  const typed = text.trim();
  if (!typed.startsWith('/')) return undefined;
  const names = litSlashMenuNames(visible);
  if (names === undefined) return undefined;
  return names.includes(typed.split(/\s+/u)[0] as string) ? undefined : names[0];
}
