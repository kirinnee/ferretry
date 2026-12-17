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
/** A tool call's heading before its result row is drawn: `Bash(ls -la)`, `Update(src/a.ts)`, `server - tool (MCP)(x)`. */
const TOOL_HEADING = /^(?:[A-Z][A-Za-z0-9_]*\(.*\)|.*\(MCP\)\(.*\))$/u;
/** The first row of a call's heading that wraps over several rows: the name and its opening parenthesis. */
const TOOL_OPENING = /^(?:[A-Z][A-Za-z0-9_]*\(|.*\(MCP\)\()/u;
/** The hint on a collapsed or live tool group (`Searched for 2 patterns, read 3 files (ctrl+o to expand)`, `Calling deploy… (ctrl+o to expand)`). */
const EXPAND_HINT = /\(ctrl\+o to expand\)/u;
/** A one-row status of work in progress (`Waiting · 4s`, `Reading 2 files…`). */
const STATUS_ROW =
  /^(?:Calling|Searching|Searched|Reading|Read|Fetching|Running|Waiting|Listing|Writing|Updating)\b.*(?:…|\.\.\.|·\s*\d+\s?(?:ms|s|m))$/u;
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

const count = (text: string, char: string): number => text.split(char).length - 1;

/**
 * Whether a paragraph is a tool call's, drawn or not yet finished: it holds a result row or an expand hint, is a heading
 * (one row shaped like a call, or a call whose arguments wrapped so its parenthesis is still open on the first row), or
 * is a one-row status of work in progress.
 */
function isToolParagraph(paragraph: readonly string[]): boolean {
  if (paragraph.some(row => RESULT_ROW.test(row) || EXPAND_HINT.test(row))) return true;
  const first = (paragraph[0] as string).trim();
  if (paragraph.length === 1) return TOOL_HEADING.test(first) || STATUS_ROW.test(first);
  return TOOL_OPENING.test(first) && count(first, '(') > count(first, ')');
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
    if (isToolParagraph(paragraph)) break;
    if (words.length > 0) words.push('');
    words.push(...paragraph);
  }
  const text = rejoinWraps(words, { columns, indent: BLOCK_INDENT });
  return normalizeForCover(text) === '' ? undefined : text;
}
