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
 *        curl -s https://example.com   the BLOCK: every line 3 or more spaces in — ALL of it is the command
 *        more command lines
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

/** The raw rows of a dialog read, or why they could not be. */
export type BashDialogReading =
  | {
      readonly sure: true;
      /** The command: the whole block (shape A), or the rows between the two fences (shape B). */
      readonly command: string;
      /** What the MODEL wrote about the command (never part of it): shape B only, the rows above its first fence. */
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
  // A rule counts only as a RAW row from column 0 (no gutter, no indent): every row of a command is drawn further in.
  const rules = rows.flatMap((line, index) =>
    RULE.test(line.trim()) && RULE_AT_EDGE.test(above[index] as string) ? [index] : [],
  );
  const titles = rows.flatMap((line, index) => (TITLE.test(line.trim()) ? [index] : []));
  // Nothing is guessed: the lines after the FIRST title (a forged second one hides nothing), else after the rule, else the last few rows.
  const unsure = (): BashDialogReading => {
    let from = Math.max(0, rows.length - UNSURE_TAIL_ROWS);
    if (rules.length > 0) from = (rules[0] as number) + 1;
    if (titles.length > 0) from = (titles[0] as number) + 1;
    return { sure: false, raw: trimEdges(rows.slice(from)) };
  };
  // A carriage return INSIDE a row (not the one a row may end with) is dropped before the look, so a command could be drawn over
  // itself and read as another: not sure. One at the very END of a row is only how a pane may end a line.
  if (above.some(line => /\r(?!$)/u.test(line))) return unsure();
  if (rules.length !== 1 || titles.length !== 1) return unsure();
  const rule = rules[0] as number;
  const title = titles[0] as number;
  if (rule >= title || indentOf(rows[title] as string) !== HINT_INDENT) return unsure();
  if (!rows.slice(rule + 1, title).every(line => FENCE.test(line.trim()))) return unsure();

  const seg = rows.slice(title + 1);
  const read = shapeA(seg) ?? shapeB(seg);
  // A character nobody sees (`hasHidden`), in the command or in what the model wrote about it, makes the dialog look different
  // from what runs: not sure. Looked for in the RAW rows: trimming one takes some of them off its end.
  // More than COMMAND_SHOWN_LIMIT characters is more than a card can carry, so it is not read (Claude itself draws the whole
  // command: real 2.1.353, up to 1500 characters), nor is a command whose last row ends in a cut mark.
  return read === undefined ||
    above.slice(rule).some(line => hasHidden(line.replaceAll('\r', '')) || hasWrittenInvisible(line)) ||
    mayBeCut(read.command)
    ? unsure()
    : read;
}

/** What a shape reader returns when the rows are its shape. */
type Sure = Extract<BashDialogReading, { readonly sure: true }>;

/** 2.1.220 and 2.1.281: hint zone (1 in), empty line, block (3 or more in), notice and fence. */
function shapeA(seg: readonly string[]): Sure | undefined {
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
  // The whole block is the command, always: a description cannot be told from a second command line or a broken one.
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
  // The pane may draw ONE empty row before the first fence and after the second (it seems to depend on its height): empty rows at
  // the end of the description and at the start of what follows are dropped. An empty row INSIDE either, or in the block, is not.
  const description = rows.slice(0, first);
  while (description.length > 0 && (description.at(-1) as string).trim() === '') description.pop();
  const block = rows.slice(first + 1, second);
  const after = rows.slice(second + 1);
  while (after.length > 0 && (after[0] as string).trim() === '') after.shift();
  const reason = after.map(line => line.trim()).filter(line => line !== '');
  if (description.some(line => indentOf(line) !== HINT_INDENT)) return undefined;
  if (block.length === 0 || block.some(line => line.trim() === '')) return undefined;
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

/** How much of the raw rows a card may carry. */
const RAW_LIMIT = 300;

const hiddenNote = (hidden: number): string =>
  `… ${hidden} more line${hidden === 1 ? ' is' : 's are'} hidden, look at the terminal`;

/**
 * Rows as one text of at most `limit` characters, cut only at a whole ROW: the last row says how many are hidden. Only this
 * function adds that row, so no row an agent writes can stand for it. A first row that alone does not fit is cut with an
 * ellipsis and counted as hidden.
 */
export function fitRows(rows: readonly string[], limit: number): string {
  const whole = rows.join('\n');
  if (whole.length <= limit) return whole;
  const room = limit - hiddenNote(rows.length).length - 1;
  const kept: string[] = [];
  let used = 0;
  for (const row of rows) {
    const next = used + (kept.length === 0 ? 0 : 1) + row.length;
    if (next > room) break;
    kept.push(row);
    used = next;
  }
  const shown = kept.length === 0 ? [`${(rows[0] as string).slice(0, Math.max(0, room - 1))}…`] : kept;
  return [...shown, hiddenNote(rows.length - kept.length)].join('\n');
}

/** The raw rows of an unsure reading as one text a card can show: whole when it fits, else cut at a row with that said. */
export const rawDialogText = (raw: readonly string[]): string => fitRows(raw, RAW_LIMIT);

/**
 * THE ONE TEST for "this may only be denied": what is asked is not known WHOLE. Either a command, a tool call or a fetch was asked for and
 * the parsers left `what` out (they could not read it for sure or could not keep it whole), or the question is of a kind nobody has a reading for
 * (`other`: an unknown title, an unknown Codex question), so what it runs may stand nowhere on the card. The daemon's answer path and
 * the card both ask this.
 */
export const commandNotWhole = (request: { readonly action: string; readonly what?: string | undefined }): boolean =>
  request.action === 'other' ||
  ((request.action === 'run' || request.action === 'use' || request.action === 'fetch') && request.what === undefined);

/** A Codex "run the following command" read from the rows between its question and its choices (empty rows left out). */
export type CodexCommandReading =
  | { readonly sure: true; readonly command: string; readonly reason?: string }
  | { readonly sure: false; readonly raw: readonly string[] };

/**
 * The longest command a card (and Warden) carries: ONE limit for both. A command of exactly this many characters is whole; one
 * of more is not, and neither is a last row ending in the cut mark. (A request `what` is cut at this length, with the mark.)
 */
export const COMMAND_SHOWN_LIMIT = 500;
/**
 * The longest `what` of a request a PROGRAM sent as data (an ACP agent): nothing of it was read off a screen, so it is known whole at any
 * length, and what does not fit can only be denied. An agent's commands are long, so the card carries them long and scrolls.
 */
export const REQUEST_SHOWN_LIMIT = 16_000;
const RULE_AT_EDGE = /^[─━]/u;
export const mayBeCut = (command: string): boolean => command.length > COMMAND_SHOWN_LIMIT || command.endsWith('…');
/**
 * Characters nobody sees, or that turn the text around them: control (C0, C1), format (bidi, zero width, byte order mark), line and
 * paragraph separators, every other character a font may leave out, the spaces that are no space to a shell, and the braille blank
 * (U+2800: a symbol that draws as an empty cell).
 */
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]|(?! )\p{Zs}/u;
/** What is allowed of them: a tab is only a space, a line break is a row, and the two selectors only pick how an emoji is drawn. */
const HARMLESS = /\t|\n|\uFE0E|\uFE0F/gu;
/** Whether a text can look different on a card from what it is: such a command is never offered with Allow. */
export const hasHidden = (text: string): boolean => HIDDEN.test(text.replace(HARMLESS, ''));
/**
 * Claude Code draws a character nobody sees as its LETTERS (`<U+200B>`, four to six hex digits). The card shows that honestly, but what runs
 * is not what stands there, so a command, path or address that holds those letters is not whole. (A text that really holds them is denied
 * too: accepted.) Looked for beside {@link hasHidden}, never instead of it.
 */
export const hasWrittenInvisible = (text: string): boolean => /<U\+[0-9A-F]{4,6}>/iu.test(text);
/** What the card says when {@link hasWrittenInvisible} left only Deny. */
export const INVISIBLE_SENTENCE = 'It has an invisible character in it.';
/**
 * Claude draws "↑ N more lines" under the choices when its box is taller than the pane: part of the dialog is out of sight, so
 * the rows above the question are not the whole of it. The ONE test of that row (a pane reader and Warden both ask it).
 */
const MORE_LINES_ROW = /^↑\s*\d+\s+more\s+lines?$/iu;
export const isMoreLinesRow = (row: string): boolean => MORE_LINES_ROW.test(row.replace(/^\s*[│|]\s?/u, '').trim());
const CODEX_TYPED = /^\$\s/u;
const CODEX_REASON = /^Reason:\s*/u;

/**
 * SURE only when exactly ONE row begins with `$ ` and it is the LAST row: Codex draws a command's second line, and the rest of a
 * line broken at the pane edge, at the same place, so any row after it may belong to the command. Two `$ ` rows (a Reason is the
 * agent's text and may hold a made-up one) are not sure either. Not sure keeps every row, Environment and Reason included.
 */
export function readCodexCommand(rows: readonly string[]): CodexCommandReading {
  const typed = rows.flatMap((row, index) => (CODEX_TYPED.test(row) ? [index] : []));
  const at = typed[0];
  if (typed.length !== 1 || at !== rows.length - 1) return { sure: false, raw: rows };
  const command = (rows[at] as string).slice(1).trim();
  if (command === '' || rows.some(hasHidden) || mayBeCut(command)) return { sure: false, raw: rows };
  // The Reason may be broken over rows on a narrow pane: everything from its row down to the command row.
  const reasonAt = rows.findIndex(row => CODEX_REASON.test(row));
  const reason =
    reasonAt < 0
      ? undefined
      : [(rows[reasonAt] as string).replace(CODEX_REASON, ''), ...rows.slice(reasonAt + 1, at)].join(' ').trim();
  return { sure: true, command, ...(reason === undefined || reason === '' ? {} : { reason }) };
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
