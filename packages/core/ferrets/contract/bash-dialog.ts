/**
 * HOW A CLAUDE `Bash command` DIALOG IS READ — the one place two programs must agree (the pane readers of Claude Code and of
 * Terminals, which record the command a card shows, and Warden, which presses a Yes only on one command line).
 *
 * Claude draws the dialog like this (2.1.220 draws no hint; the hint's words and its length change from one release to the
 * next, and a narrow pane breaks it over several lines):
 *
 *     ────────────────────────────  one full-width rule
 *      Bash command                 the title, 1 space in
 *      Tip: auto mode handles …     the HINT ZONE: lines directly under the title, 1 space in, up to the first empty line
 *
 *        curl -s https://example.com   the BLOCK: every line 3 or more spaces in (the command, then its description)
 *        Fetch example
 *
 *      This command requires approval
 *
 *      Do you want to proceed?
 *
 * The command is read by that SHAPE and never by the words of the hint, because a reader that threw the indents and the empty
 * lines away could not tell a broken hint from a command (the card then showed the hint as the command). When the lines do
 * not have exactly this shape the reading says it is NOT SURE: nothing is guessed, the raw lines are shown, and a person is
 * never offered "Always allow" for a command nobody could read.
 */

/** Claude's full-width rule above a dialog. */
const RULE = /^[─━]{20,}$/u;
/** A diff's dashed fence. */
const FENCE = /^[╌┄-]{20,}$/u;
const TITLE = /^bash command$/iu;
const NOTICE = 'This command requires approval';
/** The block's lines sit this far in or further; the title, the hint and the notice sit nearer. */
const BLOCK_INDENT = 3;
const HINT_INDENT = 1;
/** With no title and no rule in the rows, this many rows above the question are shown. */
const UNSURE_TAIL_ROWS = 8;
/** A line's remaining room that still counts as "this line may have been broken here". */
const WRAP_MARGIN = 3;

/** The raw rows of a dialog read, or why they could not be. */
export type BashDialogReading =
  | {
      readonly sure: true;
      /** The command: one block line, or the whole block when a description cannot be told from a broken line. */
      readonly command: string;
      /** What the MODEL wrote about the command (never part of it): a line under a one-line command that is clearly not its continuation, or the rows above it. */
      readonly description?: string;
      /** What Claude itself says about the question (2.1.353: `Rule Bash(echo *) … overrides auto mode.`), never part of the command. */
      readonly reason?: string;
    }
  | {
      readonly sure: false;
      /** The raw lines between the title (or the rule, or the top of the window) and the question, edges trimmed. */
      readonly raw: readonly string[];
    };

/** A row with the box gutter (`│` at the left edge, and its twin at the right) removed and the right edge trimmed. */
function row(line: string): string {
  const text = line.replaceAll('\r', '');
  const boxed = /^[│|]/u.test(text);
  const open = boxed ? text.slice(1) : text;
  return (boxed ? open.replace(/\s*[│|]\s*$/u, '') : open).trimEnd();
}

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** Whether a line that ends at `before` may have been broken there: the next word would not have fitted. */
function mayHaveBroken(before: string, next: string, width: number): boolean {
  const word = next.trim().split(/\s+/u)[0] ?? '';
  return before.length + 1 + word.length >= width - WRAP_MARGIN;
}

const trimEdges = (lines: readonly string[]): string[] => {
  let from = 0;
  let to = lines.length;
  while (from < to && (lines[from] as string).trim() === '') from += 1;
  while (to > from && (lines[to - 1] as string).trim() === '') to -= 1;
  return lines.slice(from, to);
};

/**
 * Reads the dialog from the raw screen rows ABOVE its question (the question not included; at most the reach the caller
 * allows), indents and empty lines kept.
 *
 * SURE means ALL of it: exactly one rule and exactly one `Bash command` title in the rows, the rule first; the title directly
 * under it (a dashed fence may sit between); a hint zone that is empty, or lines 1 space in closed by an empty line; then
 * exactly one block of lines 3 or more spaces in; and after it nothing but one approval notice and one fence. Anything
 * else — a second rule or title, a line less than 3 in inside the block, a command drawn directly under the title, a title
 * scrolled out — is not sure.
 */
export function readBashDialog(above: readonly string[]): BashDialogReading {
  const rows = above.map(row);
  const rules = rows.flatMap((line, index) => (RULE.test(line.trim()) ? [index] : []));
  const titles = rows.flatMap((line, index) => (TITLE.test(line.trim()) ? [index] : []));
  // Nothing is guessed: the lines after the FIRST title (a forged second one hides nothing), else after the rule, else the last few rows.
  const unsure = (): BashDialogReading => ({
    sure: false,
    raw: trimEdges(
      rows.slice(
        titles.length > 0
          ? (titles[0] as number) + 1
          : rules.length > 0
            ? (rules[0] as number) + 1
            : Math.max(0, rows.length - UNSURE_TAIL_ROWS),
      ),
    ),
  });
  if (rules.length !== 1 || titles.length !== 1) return unsure();
  const rule = rules[0] as number;
  const title = titles[0] as number;
  if (rule >= title || indentOf(rows[title] as string) !== HINT_INDENT) return unsure();
  if (!rows.slice(rule + 1, title).every(line => FENCE.test(line.trim()))) return unsure();
  const width = (rows[rule] as string).trim().length + indentOf(rows[rule] as string);

  const seg = rows.slice(title + 1);
  return shapeA(seg, width) ?? shapeB(seg) ?? unsure();
}

/** What a shape reader returns when the rows are its shape. */
type Sure = Extract<BashDialogReading, { readonly sure: true }>;

/** 2.1.220 and 2.1.281: hint zone (1 in), empty line, block (3 or more in), notice and fence. */
function shapeA(seg: readonly string[], width: number): Sure | undefined {
  let at = 0;
  while (at < seg.length && (seg[at] as string).trim() !== '' && indentOf(seg[at] as string) === HINT_INDENT) at += 1;
  // The hint zone is closed by an empty line: a line that is neither empty nor 1 in, or the end of the rows, is a command
  // drawn directly under the title (or a dialog that ends there).
  if (at >= seg.length || (seg[at] as string).trim() !== '') return undefined;
  while (at < seg.length && (seg[at] as string).trim() === '') at += 1;
  const block: string[] = [];
  while (at < seg.length && (seg[at] as string).trim() !== '' && indentOf(seg[at] as string) >= BLOCK_INDENT) {
    block.push(seg[at] as string);
    at += 1;
  }
  if (block.length === 0) return undefined;
  let notice = false;
  let fence = false;
  for (; at < seg.length; at += 1) {
    const line = (seg[at] as string).trim();
    if (line === '') continue;
    if (indentOf(seg[at] as string) >= BLOCK_INDENT) return undefined;
    if (!notice && line === NOTICE) notice = true;
    else if (!fence && FENCE.test(line)) fence = true;
    else return undefined;
  }
  const cut = Math.min(...block.map(indentOf));
  const lines = block.map(line => line.slice(cut));
  if (lines.length === 2 && !mayHaveBroken(block[0] as string, lines[1] as string, width))
    return { sure: true, command: lines[0] as string, description: lines[1] as string };
  return { sure: true, command: lines.join('\n') };
}

/** The gutter a several-line command is drawn behind in 2.1.353: `│` and one space, and one more space on a broken row. */
const GUTTER = /^ │ ?/u;

/**
 * 2.1.353, no empty line anywhere above the reason: the description (1 in), a fence, the COMMAND, a fence, then the reason
 * rows (1 in) up to the question. A command of several lines is drawn behind the gutter; a row of it broken at the pane edge
 * carries one more space. The command is only what sits between the two fences, so nothing it prints can end the block.
 */
function shapeB(seg: readonly string[]): Sure | undefined {
  const rows = seg.map(line => line.trimEnd());
  // A fence counts only as a RAW row from column 0, dashes only: a command's own rows start with a space.
  const fences = rows.flatMap((line, index) => (FENCE.test(line) ? [index] : []));
  if (fences.length !== 2) return undefined;
  const [first, second] = fences as [number, number];
  if ((rows[first] as string).length !== (rows[second] as string).length) return undefined;
  const description = rows.slice(0, first);
  const block = rows.slice(first + 1, second);
  const after = rows.slice(second + 1);
  const reason = after.map(line => line.trim()).filter(line => line !== '');
  if (description.some(line => indentOf(line) !== HINT_INDENT)) return undefined;
  if (block.length === 0 || block.some(line => line.trim() === '')) return undefined;
  // The reason rows sit right under the fence, 1 in; an empty row only ends them.
  if (reason.length > 0 && (after[0] as string).trim() === '') return undefined;
  if (after.some(line => line.trim() !== '' && indentOf(line) !== HINT_INDENT)) return undefined;
  // Behind the gutter on EVERY row, or on none (1 in): a mixed block is not read.
  const guttered = block.filter(line => GUTTER.test(line)).length;
  if (guttered !== 0 && guttered !== block.length) return undefined;
  if (guttered === 0 && block.some(line => indentOf(line) !== HINT_INDENT)) return undefined;
  const lines = block.map(line => (guttered === 0 ? line.slice(HINT_INDENT) : line.replace(GUTTER, '')));
  return {
    sure: true,
    command: lines.join('\n'),
    ...(description.length === 0 ? {} : { description: description.map(line => line.trim()).join('\n') }),
    ...(reason.length === 0 ? {} : { reason: reason.join('\n') }),
  };
}

/**
 * What a card is told besides the command, in the one text field a request has (`detail`): what the model wrote folded to one
 * paragraph, then ONE empty line, then what Claude says. The card splits it at that empty line; a reading with neither has no detail.
 */
export function bashDetail(reading: Extract<BashDialogReading, { readonly sure: true }>): string | undefined {
  // The agent's text is the MODEL's: folded to ONE paragraph, so that no empty line (and no false reason) can be written into it.
  const says = reading.description?.replace(/\s+/gu, ' ').trim();
  if (reading.reason === undefined) return says;
  return `${says ?? ''}\n\n${reading.reason}`;
}

/** How much of the raw lines a card may carry, and what it says when the rest is cut. */
const RAW_LIMIT = 300;
const RAW_CUT = '\n… the rest is in the terminal';

/** The raw lines of an unsure reading as one text a card can show: whole when it fits, else cut with that said. */
export function rawDialogText(raw: readonly string[]): string {
  const text = raw.join('\n');
  return text.length <= RAW_LIMIT ? text : `${text.slice(0, RAW_LIMIT - RAW_CUT.length)}${RAW_CUT}`;
}

/** The ONE hint Claude 2.1.281 draws under the title, spelled as it is on a wide pane. */
export const KNOWN_BASH_TIP = 'Tip: auto mode handles these prompts for you — choose "switch to auto mode" below';

/**
 * The lines of a Bash dialog's body (trimmed, empty lines removed) with the known tip taken away — and only when the walk along
 * the tip ends exactly at its end. Warden's Yes is bound to that reading, so it is the NARROW one: the FIRST line starts the
 * tip, each next line is what comes next in it (directly, or after the one space a break may have eaten), and the lines
 * go only if the last of them ends the tip. Anything else takes nothing away: every line stays, so a command can never hide
 * behind `Tip:`. Once only: a second tip stays.
 */
export function withoutKnownTip(body: readonly string[]): readonly string[] {
  let at = 0;
  let used = 0;
  while (used < body.length && at < KNOWN_BASH_TIP.length) {
    if (used > 0 && KNOWN_BASH_TIP[at] === ' ') at += 1;
    const line = body[used] as string;
    if (line === '' || KNOWN_BASH_TIP.slice(at, at + line.length) !== line) return body;
    at += line.length;
    used += 1;
  }
  return at === KNOWN_BASH_TIP.length ? body.slice(used) : body;
}
