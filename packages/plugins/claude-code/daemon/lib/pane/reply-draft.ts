import { normalizeForCover, rejoinWraps } from '@ferretry/std';

/**
 * THE REPLY CLAUDE CODE IS WRITING, READ OFF ITS SCREEN (`docs/reply-streaming.md`), pure.
 *
 * Claude Code paints a reply as it streams while its transcript file gets the message only when it is finished (measured,
 * 2.1.327: text on screen 0.42 s after Enter, repainted about every 0.55 s). The screen shows, top to bottom: the
 * conversation (each user prompt as a flush `❯ ` row, each assistant block as a flush `● ` row followed by rows indented
 * two columns, a tool call as `● Name(args)` with a `⎿` result row), then a status row (`✻ Cooked for 7s`, `✢ Thinking…`),
 * then the composer between two flush rules, then the footer.
 *
 * The reply is the LAST `●` block after the last user prompt, when that block is words and not a tool call.
 */

/** A flush rule: the line Claude draws above and below its composer. */
const FLUSH_RULE = /^[─━]{3,}/u;
/** Claude's prompt row (a user prompt in the conversation, or the composer itself). */
const PROMPT_ROW = /^[❯>](?:\s|$)/u;
/** The marker of an assistant block (`●` on Linux terminals, `⏺` on macOS); a bare marker is a block that has no words yet. */
const BLOCK_MARKER = /^[●⏺](?:\s|$)/u;
/** A tool call's result row. */
const RESULT_ROW = /^\s*⎿/u;
/**
 * The name Claude shows for a tool: `Bash`, `Update`, `Fetch`, and a display name with spaces, `Web Search`, `Read Notebook`,
 * `Kill Shell`: capitalised words, at most four, the paren right after the last (`See (1)` and `Read the docs(` are prose).
 */
const TOOL_NAME = '[A-Z][A-Za-z0-9_]*(?: [A-Z][A-Za-z0-9_]*){0,3}';
/** The first row of a call's heading: the name and its opening parenthesis, `Web Search("query`, `server - tool (MCP)(x`. */
const TOOL_OPENING = new RegExp(`^(?:${TOOL_NAME}\\(|.*\\(MCP\\)\\()`, 'u');
/** The hint on a collapsed or live tool group (`Searched for 2 patterns, read 3 files (ctrl+o to expand)`, `Calling deploy… (ctrl+o to expand)`). */
const EXPAND_HINT = /\(ctrl\+o to expand\)/u;
/** What a tool group counts: the nouns measured on 2.1.353 (`2 patterns`, `1 file`, `1 shell command`), never any word. */
const COUNTED =
  '\\d+ (?:patterns?|files?|shell commands?|commands?|searches|directories|directory|URLs?|pages?|MCP tools?)';
/**
 * A tool group Claude collapsed to one row of counted clauses (`Searched for 2 patterns, read 1 file, ran 1 shell command ·
 * 3 failed`): the measured verbs and nouns only, so `Found 3 viable options` is a sentence.
 */
const COLLAPSED_GROUP = new RegExp(
  `^(?:Searched for|Read|Ran|Listed|Fetched|Wrote|Edited|Updated) ${COUNTED}(?:, (?:searched for|read|ran|listed|fetched|wrote|edited|updated) ${COUNTED})*(?: · .+)?$`,
  'u',
);
/** A live group (`Searching for 2 patterns, reading 1 file · 2s…`, `Reading 2 files…`): the measured clauses and a tail. */
const LIVE_GROUP = new RegExp(
  `^(?:Searching for|Reading|Running|Fetching|Listing|Writing|Updating) ${COUNTED}(?:, (?:searching for|reading|running|fetching|listing|writing|updating) ${COUNTED})*(?:…|\\.\\.\\.| · (?:\\d+[hms] ?)+…?)$`,
  'u',
);
/** The two other measured one-row statuses: `Waiting · 7s` and `Calling deploy…`. */
const STATUS_ROW = /^(?:Waiting · (?:\d+[hms] ?)+|Calling \S+…)$/u;
/** The columns Claude indents a block's rows by (the marker and its space). */
const BLOCK_INDENT = 2;

/** The rows above the composer (its top rule is the second flush rule from the bottom), or `undefined` with no composer. */
function conversationRows(lines: readonly string[]): readonly string[] | undefined {
  const rules: number[] = [];
  for (const [index, line] of lines.entries()) if (FLUSH_RULE.test(line)) rules.push(index);
  const top = rules.at(-2);
  const bottom = rules.at(-1);
  if (top === undefined || bottom === undefined) return undefined;
  const between = lines.slice(top + 1, bottom).filter(line => line.trim() !== '');
  return between.length > 0 && PROMPT_ROW.test(between[0] as string) ? lines.slice(0, top) : undefined;
}

/** Paragraphs of a block's rows: runs of rows between blank rows. */
function paragraphsOf(rows: readonly string[]): readonly (readonly string[])[] {
  const paragraphs: string[][] = [];
  let open = false;
  for (const row of rows) {
    if (row.trim() === '') {
      open = false;
      continue;
    }
    if (!open) paragraphs.push([]);
    (paragraphs.at(-1) as string[]).push(row);
    open = true;
  }
  return paragraphs;
}

/**
 * The last row of the call heading that opens at `rows[from]`, or `-1` when none does. A heading is a call-shaped first row
 * and then, on rows that wrap (the continuation is indented under the arguments), everything up to the row that closes its
 * parenthesis; it ends the paragraph or is followed by its `⎿` result row. A heading cut before it closes runs to the
 * end of the paragraph. `Foo(bar) returns the value` closes but is a sentence, so it is not one. A parenthesis inside a
 * double-quoted argument (`Web Search("What does ) mean`) is text: quotes are tracked across the wrapped rows.
 */
function headingEnd(rows: readonly string[], from: number): number {
  if (!TOOL_OPENING.test(rows[from] as string)) return -1;
  let depth = 0;
  let quoted = false;
  for (let index = from; index < rows.length; index += 1) {
    const row = rows[index] as string;
    for (const char of row) {
      if (char === '"') quoted = !quoted;
      else if (!quoted && char === '(') depth += 1;
      else if (!quoted && char === ')') depth -= 1;
    }
    if (depth > 0 || quoted) continue;
    const next = rows[index + 1];
    return row.endsWith(')') && (next === undefined || RESULT_ROW.test(next)) ? index : -1;
  }
  return rows.length - 1;
}

/** A one-row status of work in progress, a live or collapsed group, or the expand hint: dropped alone, the rows around it stay. */
const isStatusRow = (row: string): boolean =>
  EXPAND_HINT.test(row) || STATUS_ROW.test(row) || LIVE_GROUP.test(row) || COLLAPSED_GROUP.test(row);

/**
 * The rows of a paragraph that are the assistant's words, and whether a tool's own rows ended it. Claude blinks the `●` of a
 * running call, so a heading can be drawn as an indented row right under the words above it, in the same paragraph. A
 * status row (a live group, a collapsed group, an expand hint) is dropped alone and the words after it stay. A call heading
 * (one row shaped like a call, or one whose arguments wrapped or were cut) or a result row begins the tool's own output:
 * the heading's rows are dropped, and so is everything after a result row in the block.
 */
function splitToolRows(paragraph: readonly string[]): { readonly words: readonly string[]; readonly tool: boolean } {
  const rows = paragraph.map(row => row.trim());
  const words: string[] = [];
  for (let index = 0; index < paragraph.length; index += 1) {
    const row = rows[index] as string;
    if (RESULT_ROW.test(row)) return { words, tool: true };
    if (headingEnd(rows, index) >= 0) return { words, tool: true };
    if (!isStatusRow(row)) words.push(paragraph[index] as string);
  }
  return { words, tool: false };
}

/**
 * The words of the reply Claude Code is painting on `screen` (a capture of the pane with its scrollback, drawn
 * `columns` wide), or `undefined` when the screen shows none: no composer, no assistant block after the last user
 * prompt, the last block is a tool call, or it has no words yet. Hard wraps are re-joined; paragraph breaks stay.
 */
export function parseClaudeReply(screen: string, columns: number): string | undefined {
  const rows = conversationRows(screen.replaceAll('\r\n', '\n').split('\n'));
  if (rows === undefined) return undefined;
  const prompt = rows.findLastIndex(row => PROMPT_ROW.test(row));
  let start = -1;
  for (let index = prompt + 1; index < rows.length; index += 1)
    if (BLOCK_MARKER.test(rows[index] as string)) start = index;
  if (start < 0) return undefined;
  // The block: its marker row, then every row that is blank or indented. A flush row (a spinner, a status, the next
  // marker) is not part of it.
  const block = [(rows[start] as string).slice(BLOCK_INDENT)];
  for (const row of rows.slice(start + 1)) {
    if (row.trim() !== '' && !row.startsWith(' ')) break;
    block.push(row.startsWith('  ') ? row.slice(BLOCK_INDENT) : row.trim());
  }
  const words: string[] = [];
  for (const paragraph of paragraphsOf(block)) {
    const { words: kept, tool } = splitToolRows(paragraph);
    if (kept.length > 0) {
      if (words.length > 0) words.push('');
      words.push(...kept);
    }
    if (tool) break;
  }
  const text = rejoinWraps(words, { columns, indent: BLOCK_INDENT });
  return normalizeForCover(text) === '' ? undefined : text;
}
