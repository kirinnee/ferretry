import { normalizeForCover, rejoinWraps } from '@ferretry/std';

/**
 * THE REPLY CODEX IS WRITING, READ OFF ITS SCREEN (`docs/reply-streaming.md`), pure.
 *
 * Codex paints a reply as it streams while its rollout file gets the message only when it is finished (measured, 0.170.0:
 * text on screen 0.32 s after Enter, repainted about every 0.1 s). The screen shows, top to bottom: the conversation (each
 * user prompt as a flush `› ` row, each cell as a flush `• ` row followed by rows indented two columns: the agent's
 * message, or `• Ran ls` with a `└` result row, or `• Added a.txt (+2 -0)` with its diff rows, or the live
 * `• Working (3s • esc to interrupt)` row), an approval overlay when Codex asks (`Would you like to …`, with its options
 * as the composer's rows), a `Worked for 3s` row when the turn is over, the composer (a flush `› ` row) and its footer.
 *
 * The reply is the LAST `•` cell after the last user prompt, when that cell is the agent's words and the turn is not over.
 */

/** Codex's prompt row: a user prompt in the conversation, or the composer itself (the last one on the screen). */
const PROMPT_ROW = /^›(?:\s|$)/u;
/** The composer row while a choice is open (`› 1. Yes, proceed (y)`): an approval waits for a person, nothing is written. */
const CHOICE_ROW = /^›\s*\d+\.\s/u;
/** The marker of a cell. */
const CELL_MARKER = /^•(?:\s|$)/u;
/** The sub-row of a cell that is not the agent's words: a command's output, a tip, a step. */
const SUB_ROW = /^\s*└/u;
/** A row only a work cell has: a result (`└`), a command's continuation (`│`) or a diff row (`1 +hi`, `12 -old`). */
const WORK_ROW = /^\s*(?:[└│]|\d+\s[+-])/u;
/** The change count on an edit cell's heading (`Edited src/a.ts (+2 -1)`): only a cell that edits files has it. */
const DIFFSTAT = /\(\+\d+ -\d+\)/u;
/** The first row of an approval overlay drawn under a cell (`Would you like to make the following edits?`). */
const APPROVAL_ROW = /^\s*Would you like to\b/u;
/**
 * The row Codex draws when a turn is over: indented (`Worked for 3s • 01:42`) or ruled flush (`─ Worked for 3s ───`).
 * It carries a duration, so a sentence of the agent's that starts the same way is not mistaken for it.
 */
const WORKED_ROW = /^[\s─]*Worked for (?:\d+\s?(?:ms|[smhd])\s?)+(?:[•─].*)?$/u;
/** What a cell that is not the agent's words starts with. */
const WORK_CELL =
  /^(?:Ran|Running|Explored|Exploring|Edited|Editing|Added|Updated|Called|Calling|Searched|Searching|Waited|Waiting|Viewed|Viewing|Listed|Listing|Read|Reading|Fetched|Fetching|Working|Planning|Thinking|Applied|Applying|Deleted|Created|Messages to be submitted)\b/u;
/** The columns Codex indents a cell's rows by (the marker and its space). */
const CELL_INDENT = 2;

/** Whether a cell's first paragraph is a work or status cell (not the agent talking). */
function isWorkCell(paragraph: readonly string[]): boolean {
  const first = paragraph[0] as string;
  // An edit cell is work whatever rows follow it (its diff, a `+ Show details` hint, an overlay's words).
  if (DIFFSTAT.test(first)) return true;
  if (!WORK_CELL.test(first)) return false;
  // A cell with a result, continuation or diff row is work; so is a one-row heading nobody has finished a sentence on (`Running ls -la`).
  return paragraph.some(row => WORK_ROW.test(row)) || (paragraph.length === 1 && !/[.!?:]$/u.test(first.trimEnd()));
}

/**
 * The words of the reply Codex is painting on `screen` (a capture of the pane with its scrollback, drawn `columns` wide),
 * or `undefined` when the screen shows none: no composer, a choice open in it (an approval), no cell after the last user
 * prompt, the last cell is work or a status, the turn is over (`Worked for` follows the words) or the cell has no words yet.
 */
export function parseCodexReply(screen: string, columns: number): string | undefined {
  const lines = screen.replaceAll('\r\n', '\n').split('\n');
  const composer = lines.findLastIndex(line => PROMPT_ROW.test(line));
  if (composer < 0 || CHOICE_ROW.test(lines[composer] as string)) return undefined;
  const rows = lines.slice(0, composer);
  const prompt = rows.findLastIndex(row => PROMPT_ROW.test(row));
  let start = -1;
  for (let index = prompt + 1; index < rows.length; index += 1)
    if (CELL_MARKER.test(rows[index] as string)) start = index;
  if (start < 0) return undefined;
  // The cell: its marker row, then every row that is blank or indented. A flush row (the next marker, a banner) ends it,
  // and so does an approval overlay drawn under it. A turn that is over (`Worked for`, indented or ruled flush) has its
  // reply in the rollout: nothing is being written.
  const cell = [(rows[start] as string).slice(CELL_INDENT)];
  for (const row of rows.slice(start + 1)) {
    if (WORKED_ROW.test(row)) return undefined;
    if (APPROVAL_ROW.test(row) || (row.trim() !== '' && !row.startsWith(' '))) break;
    cell.push(row.startsWith('  ') ? row.slice(CELL_INDENT) : row.trim());
  }
  const head = headParagraph(cell);
  if (head.length > 0 && isWorkCell(head)) return undefined;
  const sub = cell.findIndex(row => SUB_ROW.test(row));
  const text = rejoinWraps(sub < 0 ? cell : cell.slice(0, sub), { columns, indent: CELL_INDENT });
  return normalizeForCover(text) === '' ? undefined : text;
}

/** The rows of a cell up to its first blank row. */
function headParagraph(cell: readonly string[]): readonly string[] {
  const blank = cell.findIndex(row => row.trim() === '');
  return blank < 0 ? cell : cell.slice(0, blank);
}
