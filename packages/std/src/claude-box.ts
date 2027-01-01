/**
 * WHOSE ROW IS `❯ 1. …`: a menu's, or the person's own words in Claude's message box. The ONE reading every pane reader
 * shares; the terminals plugin types and sends by it, the Claude plugin reads permission questions beside it.
 *
 * Claude marks the chosen row of a menu and the first row of its message box with the same sign, so a message that begins
 * with a number (`1. Elm, 2. Pear`) looks like a menu. Read as one, it was typed and never sent, and every message after it
 * waited behind it for ever. The other mistake is the worse one: Enter on a real menu says yes to something. So a numbered
 * row is a menu's row unless it is PROVED to be the message box, and one doubt is a menu.
 *
 * The proof is how Claude draws the box, all of it together:
 *   1. the sign stands in the first column;
 *   2. the row straight above is the box's upper rule, exactly as wide as the rule below: a question that ends in a line of dashes
 *      is no box. A session's name may stand in it; a long one fills it from the left, and it still ends as a rule;
 *   3. a rule closes the box below;
 *   4. between the two stand only rows indented under the sign, and blank ones, and none of them is the chosen row of a menu.
 *
 * Neither the first column nor a rule below is enough: the choices of a real question (2.1.327) stand in column one with a rule
 * under them. But over the first choice stands its question or a blank row, never a rule; and `❯ 5. Chat about this`, which does
 * stand straight under a rule, has none below it.
 *
 * Declared GAPS, each on the safe side: of a draft too tall for the pane Claude folds the first rows away, the sign among them. Nothing
 * proves that box, so a list under "do you want to" in it is still read as a question. And a message that begins with a number and has
 * a menu of Claude pasted into it, sign and all, is still read as that menu.
 */

import { cellWidth } from './reply-draft-text.ts';

/** A prompt sign followed by a number: `❯ 1. Yes`, `› 2) No`. */
const NUMBERED = /^\s*[│|]?\s*[>›❯»]\s*\d+[.)]/u;
/** Claude's sign in the first column, with or without words after it. */
const SIGN = /^[❯>](?:[\s\u00a0]|$)/u;
/** A rule drawn from the first column. */
const RULE = /^[─━]{3,}/u;
/** The upper rule when the session's name fills it from the left (` [2 messages, oldest first … ─`): it still ends as a rule. */
const NAMED_RULE = /\s[─━]+$/u;
/** The chosen row of a menu that is drawn further in, as Claude marks it. */
const CHOSEN = /^\s+❯\s*\d+[.)]/u;
/** What a question of the harness draws and the status rows under a box never do: a numbered choice, a row of its keys, a rule. */
const OF_A_QUESTION =
  /^[─━]{3,}|^\s*[│|]?\s*(?:[>›❯»▌]\s*)?\d+[.)]\s|\b(?:enter to (?:select|confirm|submit|continue)|tab to amend|esc to (?:cancel|exit|close|go back))\b/iu;
/** A later row of the draft. */
const INDENTED = /^\s{2,}\S/u;

/** The row of the rule that closes the draft whose rows begin at `from`, or `undefined` when they are not a draft's. */
function ruleUnderDraft(lines: readonly string[], from: number): number | undefined {
  for (let index = from; index < lines.length; index += 1) {
    const line = lines[index] as string;
    if (RULE.test(line)) return index;
    if (CHOSEN.test(line) || (line.trim() !== '' && !INDENTED.test(line))) return undefined;
  }
  return undefined;
}

/** The row of the rule that closes the box whose upper rule is the row `at`, or `undefined` when that is not proved to be one. */
function closingRule(lines: readonly string[], at: number): number | undefined {
  const above = (lines[at] ?? '').trimEnd();
  if (!(RULE.test(above) || NAMED_RULE.test(above)) || !SIGN.test(lines[at + 1] ?? '')) return undefined;
  const end = ruleUnderDraft(lines, at + 2);
  return end !== undefined && cellWidth(above) === cellWidth((lines[end] as string).trimEnd()) ? end : undefined;
}

/** Whether the row `at` is a numbered row of a menu: never where something may be typed. */
export const isMenuRow = (lines: readonly string[], at: number): boolean =>
  NUMBERED.test(lines[at] ?? '') && closingRule(lines, at - 1) === undefined;

/** The lowest proved box of the frame: the rows of its two rules. */
function lowestBox(lines: readonly string[]): { readonly top: number; readonly end: number } | undefined {
  for (let top = lines.length - 1; top >= 0; top -= 1) {
    const end = closingRule(lines, top);
    if (end !== undefined) return { top, end };
  }
  return undefined;
}

/**
 * Whether the message box is the last thing Claude has drawn, with only its status rows under it. Claude draws a question of its own
 * IN PLACE of the box, so then none is open, whatever the conversation above asks and lists ("Would you like to …" over 1. and 2.).
 * One row under the box that could be a question's, or no proved box, and nothing is said.
 */
export function boxStandsLast(lines: readonly string[]): boolean {
  const box = lowestBox(lines);
  return box !== undefined && !lines.slice(box.end + 1).some(line => OF_A_QUESTION.test(line));
}

/**
 * The frame with nothing typed in Claude's message box: the same rows, the box drawn empty. What a person wrote there is no
 * question of the harness, though it be a numbered list under the words "do you want to". A frame with no box stands as it is.
 */
export function withEmptyBox(lines: readonly string[]): readonly string[] {
  const box = lowestBox(lines);
  if (box === undefined) return lines;
  return lines.map((line, at) => (at === box.top + 1 ? '❯' : at > box.top && at < box.end ? '' : line));
}
