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
/** The first row of a call's heading: the name and its opening parenthesis, `Web Search("query`, `server - tool (MCP)(x`; the rows after it are the heading's own. */
const TOOL_OPENING = new RegExp(`^(?:${TOOL_NAME}\\(|.*\\(MCP\\)\\()`, 'u');
/** The hint on a collapsed or live tool group (`Searched for 2 patterns, read 3 files (ctrl+o to expand)`, `Calling deploy… (ctrl+o to expand)`). */
const EXPAND_HINT = /\(ctrl\+o to expand\)/u;
/** What a tool group counts: the nouns measured on 2.1.353 (`2 patterns`, `1 file`, `1 shell command`), never any word. */
const COUNTED =
  '\\d+ (?:patterns?|files?|shell commands?|commands?|searches|directories|directory|URLs?|pages?|MCP tools?)';
/** Thinking folded into a group (`Thought for 2s, read 1 file, ran 2 shell commands`), or folded alone. */
const THOUGHT = 'Thought for (?:\\d+[hms] ?)+';
/**
 * A tool group Claude collapsed to one row of counted clauses (`Searched for 2 patterns, read 1 file, ran 1 shell command ·
 * 3 failed`): the measured verbs and nouns only, so `Found 3 viable options` is a sentence.
 */
const COLLAPSED_GROUP = new RegExp(
  `^(?:${THOUGHT}|(?:Searched for|Read|Ran|Listed|Fetched|Wrote|Edited|Updated) ${COUNTED})(?:, (?:searched for|read|ran|listed|fetched|wrote|edited|updated) ${COUNTED})*(?: · .+)?$`,
  'u',
);
/**
 * A live group (`Searching for 2 patterns, reading 1 file · 2s…`, `Reading 2 files…`, `Searching for 2 patterns… · 2s…`,
 * `Thinking for 12s, running 1 shell command…`, `Thinking for 1s…`): the measured clauses and a tail.
 */
const LIVE_GROUP = new RegExp(
  `^(?:Thinking for (?:\\d+[hms] ?)+|(?:Searching for|Reading|Running|Fetching|Listing|Writing|Updating) ${COUNTED})(?:, (?:searching for|reading|running|fetching|listing|writing|updating) ${COUNTED})*(?:(?:…|\\.\\.\\.)(?: · (?:\\d+[hms] ?)+…?)?| · (?:\\d+[hms] ?)+…?)$`,
  'u',
);
/** The two other measured one-row statuses: `Waiting · 7s` and `Calling deploy…`. */
const STATUS_ROW = /^(?:Waiting · (?:\d+[hms] ?)+|Calling \S+…)$/u;
/**
 * Claude's own news, drawn with the same marker as a reply: `Background command "Wait" completed (exit code 0)`, `Agent "Explore
 * the repo" finished · 4s`, `2 background agents launched (↓ to manage)`. Such a block holds no words of the ferret.
 */
const NOTICE =
  /^(?:Background command ".+" (?:completed|failed|stopped|killed|was)\b|Agent ".+" (?:finished|completed|failed|stopped|was stopped)(?:$|:| · | \()|\d+ background agents? launched\b)/u;
/** The columns Claude indents a block's rows by (the marker and its space). */
const BLOCK_INDENT = 2;

/**
 * The rows above the composer (its top rule is the second flush rule from the bottom), or `undefined` with no composer. The
 * row right above that rule is Claude's own notice row (blank, `⚠ …`, `◐ medium · /effort`) in every frame measured, so it is
 * never part of the conversation.
 */
function conversationRows(lines: readonly string[]): readonly string[] | undefined {
  const rules: number[] = [];
  for (const [index, line] of lines.entries()) if (FLUSH_RULE.test(line)) rules.push(index);
  const top = rules.at(-2);
  const bottom = rules.at(-1);
  if (top === undefined || bottom === undefined) return undefined;
  const between = lines.slice(top + 1, bottom).filter(line => line.trim() !== '');
  return between.length > 0 && PROMPT_ROW.test(between[0] as string) ? lines.slice(0, Math.max(0, top - 1)) : undefined;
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

/** A one-row status of work in progress, a live or collapsed group, or the expand hint: dropped alone, the rows around it stay. */
const isStatusRow = (row: string): boolean =>
  EXPAND_HINT.test(row) || STATUS_ROW.test(row) || LIVE_GROUP.test(row) || COLLAPSED_GROUP.test(row);

/** A paragraph's rows as the one line Claude wrapped them from. */
const unwrapped = (paragraph: readonly string[]): string => paragraph.map(row => row.trim()).join(' ');

/**
 * The rows of a paragraph that are the assistant's words, and whether a tool's own rows ended it. THE BLOCK RULE: a row that
 * opens like a call (`Web Search(`, `Bash(`, `server - tool (MCP)(`) begins a tool's heading; from that row on nothing of the
 * block is words, however the heading wraps and whatever quotes or parentheses it holds. Claude
 * blinks the `●` of a running call, so a heading can be drawn as an indented row right under the words above it, in the same
 * block: the words above stay. A status row (a live group, a collapsed group, an expand hint) is dropped alone and the words
 * after it stay. Unsure means no draft: the final reply still lands from the transcript.
 */
function splitToolRows(paragraph: readonly string[]): { readonly words: readonly string[]; readonly tool: boolean } {
  // A group longer than the pane is wide wraps, so the paragraph is also read as the one row it was.
  if (isStatusRow(unwrapped(paragraph))) return { words: [], tool: false };
  const words: string[] = [];
  for (const line of paragraph) {
    const row = line.trim();
    if (TOOL_OPENING.test(row)) return { words, tool: true };
    if (!isStatusRow(row)) words.push(line);
  }
  return { words, tool: false };
}

/**
 * The words of the reply Claude Code is painting on `screen` (a capture of the pane with its scrollback, drawn
 * `columns` wide), or `undefined` when the screen shows none: no composer, no assistant block after the last user
 * prompt, the last block is or holds a tool call with its `⎿` row, or it has no words yet. Hard wraps are re-joined; paragraph breaks stay.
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
  // A `⎿` row is a tool's result, so the block is a tool's, whatever the row above it says: Claude heads a call with the
  // call's own description (`Listing project directory · 2s`), which reads like a sentence. While the call runs its marker
  // blinks, so the same call is a block of its own in one frame and rows of the words block above it in the next. Both read
  // as nothing: a call starts only after those words are finished, and a finished block is the transcript's to show.
  if (block.some(row => RESULT_ROW.test(row))) return undefined;
  const paragraphs = paragraphsOf(block);
  if (paragraphs[0] !== undefined && NOTICE.test(unwrapped(paragraphs[0]))) return undefined;
  const words: string[] = [];
  for (const paragraph of paragraphs) {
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
