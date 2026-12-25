import {
  bashDetail,
  type CodexCommandReading,
  commandNotWhole,
  type FormKey,
  fitRows,
  hasHidden,
  hasWrittenInvisible,
  INVISIBLE_SENTENCE,
  mayBeCut,
  rawDialogText,
  readBashDialog,
  readCodexCommand,
  readFetch,
  readToolUse,
  SEVERAL_LINES,
} from '@ferretry/core-ferrets/contract';
import type {
  PermissionAction,
  PermissionOption,
  PermissionOptionKind,
  PermissionRequest,
} from '../../../contract/index.ts';

/** The harness a pane belongs to, spelled as this plugin's contract spells it. */
type Harness = 'claude-code' | 'codex';

/**
 * THE TOOL-PERMISSION PROMPT A HARNESS IS PARKED ON, read off its visible pane as data.
 *
 * Both harnesses stop before a tool they have not been allowed to run and draw the same shape: a
 * question, then a numbered choice list with a cursor on one row. Claude Code puts a titled dialog
 * under a full-width rule ("Bash command", "Read file", "Edit file", "Create file", "Fetch", "Tool use",
 * "Exit plan mode?"), Codex asks "Would you like to run the following command?" and lists the details
 * under it. The shapes here were read off real panes of Claude Code 2.1.220 and 2.1.281 and Codex
 * 0.145.0 and 0.156.1 (`tests/fixtures/permission-prompts/`), not off the harness source.
 *
 * WHY THE PANE AND NOT A HOOK. Claude's hooks can say THAT a permission prompt is up and which tool
 * asked, but not the rows its dialog offers — "don't ask again for: curl -s https://example.com" is
 * worked out inside the dialog — and an answer is a keystroke into this pane either way. So the pane is
 * the one witness that has everything a person decides on.
 *
 * RECOGNITION IS STRICT. A choice list counts only with a known question shape directly above it and
 * at least two rows numbered 1..n, all within the bottom of the frame: an ordinary numbered list in the
 * agent's own output has no such question, and a dialog that has scrolled up was already answered.
 *
 * PURE AND TOTAL: a frame in, a request or `undefined` out.
 */

/** How far up from the bottom of the frame the choice list may sit; matches `paneShowsPermissionPrompt`. */
const OPTION_WINDOW_LINES = 25;

/** How far above the first choice the question may sit — Codex lists details between them. */
const QUESTION_REACH_LINES = 12;

/** Codex lists the whole command between its question and its choices, so a long one pushes the question this far up. */
const CODEX_QUESTION_REACH_LINES = 120;

/** A question broken over rows by a narrow pane: this many at most. */
const QUESTION_ROWS = 3;

/**
 * The countdown Claude prints INSIDE its question row ("(auto-refuse in 1:52)"): it changes every second and is no part of what a person
 * decides on, so it is folded out of the QUESTION row(s) (the one nearest the choices, joined ones too) before the question is read and
 * digested; the dialog then reads like any other, with the same id each second. Never anywhere else: the same words in a command, a
 * path or the model's description are part of what is asked and stand whole, in the id.
 */
const AUTO_REFUSE = /\s*\(auto-refuse in \d+:\d+\)/giu;

/** The hint under a tool dialog's choices. */
const TAB_TO_AMEND = /\btab to amend\b/iu;

/** With no rule in reach, this many rows above the question are shown as they stand. */
const UNREAD_TAIL_ROWS = 8;

/** How far above the question a Claude dialog's rule and title may sit — an edit shows its diff there. */
const HEADER_REACH_LINES = 60;

/** One choice row: an optional cursor, a digit, a dot or paren, the label. */
const OPTION_ROW = /^(\s*[│|]?\s*)([>›❯»▌]\s*)?([1-9])[.)]\s+(\S.*)$/u;

/** An input line: the composer a harness shows when it is NOT asking anything. */
const COMPOSER = /^\s*[│|]?\s*[>›❯»](?:\s.*)?$/u;
/**
 * Claude's own footer under a question while the message box holds unsent text ("Send or clear your message to answer"):
 * the question is up, and what the person half-wrote sits in the box below it. Whether it is THIS case is decided by the
 * row directly under the choices (blank rows apart) and by nothing else — the same words typed into the box start with
 * the box's own marker, and words a command printed stand above the choices.
 */
const TEXT_IN_BOX_FOOTER = /^Send or clear your message to answer\s*·\s*ctrl\+s to stash$/u;

/** The question shapes a tool permission is asked in. */
const QUESTION = /^(?:do you want to .+\?|would you like to .+\?|exit plan mode\?|allow command\?)$/iu;

/**
 * Dialogs with a question of the same shape that are NOT a tool permission: each has its own reading
 * in `pane.ts` and its own answer path, so it must never surface as an approval card.
 */
const NOT_A_TOOL_PERMISSION = ['do you want to use this api key'];

/** Claude's full-width rule above a dialog. */
const RULE = /^[─━]{20,}$/u;

/** A diff's dashed fence, which separates rows of the dialog and never says anything. */
const FENCE = /^[╌┄-]{20,}$/u;

/** The notice Claude draws after a Bash command: chrome, never part of it (only the rows above a dialog are read by shape, see {@link readBashDialog}). */
const BASH_APPROVAL_NOTICE = 'This command requires approval';

/** The title line of a Bash dialog (any case). */
const BASH_TITLE = /^bash command$/iu;

/** The keyboard hint a harness prints after a label: `(y)`, `(p)`, `(a)`, `(esc)`, `(shift+tab)`. */
const KEY_HINT = /\s*\((?:[a-z]|esc|shift\+tab|tab)\)$/iu;

/** Codex marks its rows with a single-letter hint; Claude never does (both print `(esc)`). */
const CODEX_HINT = /\((?:y|p|a|n)\)$/u;

const LIMITS = { tool: 120, what: 500, detail: 300, question: 300, label: 300 } as const;

interface Row {
  readonly index: number;
  readonly number: number;
  readonly cursor: boolean;
  /** The cursor is Claude's own (`❯`; Codex draws `›`). */
  readonly claudeCursor: boolean;
  readonly column: number;
  label: string;
}

const clip = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

/** A line with any box-drawing gutter removed and its edges trimmed. */
const bare = (line: string): string =>
  line
    .replace(/^\s*[│|]\s?/u, '')
    .replace(/\s*[│|]\s*$/u, '')
    .trim();

/** The last run of numbered rows in the window, wrapped labels joined, or `undefined` when there is none. */
function choiceRows(
  lines: readonly string[],
  from: number,
): { readonly rows: Row[]; readonly textInBox: boolean } | undefined {
  let current: Row[] = [];
  let last: Row[] = [];
  for (let index = from; index < lines.length; index += 1) {
    const line = lines[index] as string;
    const match = OPTION_ROW.exec(line);
    if (match !== null) {
      const column = (match[1] as string).length + (match[2] ?? '').length + 3;
      const row: Row = {
        index,
        number: Number(match[3]),
        cursor: match[2] !== undefined,
        claudeCursor: match[2]?.startsWith('❯') === true,
        column,
        label: (match[4] as string).trim(),
      };
      if (row.number === 1) current = [];
      current.push(row);
      last = current;
      continue;
    }
    const tail = current.at(-1);
    const indent = line.length - line.trimStart().length;
    if (tail !== undefined && line.trim() !== '' && indent >= tail.column) {
      tail.label = `${tail.label} ${line.trim()}`;
      continue;
    }
    current = [];
  }
  if (last.length < 2 || !last.every((row, position) => row.number === position + 1)) return undefined;
  // A harness draws its choice list IN PLACE of the composer. A composer line below the list means the
  // list is something the agent wrote — "Would you like to: 1. … 2. …" — and the agent is idle.
  const below = lines.slice((last.at(-1) as Row).index + 1);
  // The footer directly under the choices says the composer below it is only a box with text in it, not an idle agent.
  const underChoices = below.find(line => line.trim() !== '');
  const textInBox = underChoices !== undefined && TEXT_IN_BOX_FOOTER.test(bare(underChoices));
  if (!textInBox && below.some(line => COMPOSER.test(line))) return undefined;
  return { rows: last, textInBox };
}

function optionKind(label: string): PermissionOptionKind {
  const lower = label.toLowerCase().replaceAll('’', "'");
  if (/^no\b/u.test(lower)) return 'deny';
  if (/^(?:yes|yes, proceed|proceed|allow|allow once)$/u.test(lower)) return 'allow';
  return /^yes\b/u.test(lower) ? 'allow-always' : 'allow';
}

/**
 * FNV-1a over the text, twice with different offsets: sixteen hex digits, stable across runs. Also the
 * id of a harness dialog (`./harness-dialog.ts`).
 */
export function promptDigest(text: string): string {
  const half = (offset: number): string => {
    let hash = offset;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  };
  return `${half(0x811c9dc5)}${half(0x050c5d1f)}`;
}

interface Subject {
  readonly tool: string;
  readonly action: PermissionAction;
  readonly what?: string | undefined;
  readonly detail?: string | undefined;
}

const after = (lines: readonly string[], prefix: RegExp): string | undefined => {
  for (const line of lines) {
    const match = prefix.exec(line);
    if (match !== null) return (match[1] as string).trim() || undefined;
  }
  return undefined;
};

/**
 * A Bash dialog read by the SHAPE of its raw rows (indents and empty lines kept, see {@link readBashDialog}), or `undefined` when
 * the rows above the question show no Bash dialog at all. When the shape is not exactly a known one the card is told so: no
 * command (`what`) and the raw lines as `detail`; a run with no command is never answered "always" (see {@link permissionAnswerKeys}).
 */
function bashSubject(lines: readonly string[], questionAt: number): Subject | undefined {
  const above = lines.slice(Math.max(0, questionAt - HEADER_REACH_LINES), questionAt);
  if (!above.some(line => BASH_TITLE.test(bare(line)) || bare(line) === BASH_APPROVAL_NOTICE)) return undefined;
  const reading = readBashDialog(above);
  if (reading.sure) return { tool: 'Bash', action: 'run', what: reading.command, detail: bashDetail(reading) };
  const raw = rawDialogText(reading.raw);
  // The invisible character Claude writes out as its letters: say so, then the rows as they stand.
  return {
    tool: 'Bash',
    action: 'run',
    detail:
      (reading.raw.some(hasWrittenInvisible) ? fitRows([INVISIBLE_SENTENCE, raw], LIMITS.detail) : raw) || undefined,
  };
}

/**
 * The rows that name a file: after the title, up to the diff's first dashed rule once a row was seen (a rule BEFORE any row is only
 * chrome), the harness's own tips left out.
 */
function pathRowsOf(
  lines: readonly string[],
  top: number,
  qTop: number,
  edit: boolean,
  meaningful: (line: string) => boolean,
): string[] {
  const rows: string[] = [];
  let titled = false;
  for (const line of lines.slice(top, qTop)) {
    if (!titled) {
      titled = meaningful(line);
      continue;
    }
    if (FENCE.test(bare(line))) {
      if (edit && rows.length > 0) break;
      continue;
    }
    if (meaningful(line)) rows.push(bare(line));
  }
  return rows;
}

/**
 * The file a path dialog is about, named only when its path stands WHOLE on ONE row: a narrow pane breaks a longer one over rows, and
 * the first row alone would name another file (the first of two rows is only the start of a path). Not whole (no row, several rows,
 * or one that ends in a cut mark): no `what` is trusted, every row stands as it is, and the person can only Deny.
 */
function pathSubject(
  tool: string,
  action: PermissionAction,
  pathRows: readonly string[],
  unwrap: (row: string) => string = row => row,
): Subject {
  const [row] = pathRows;
  return pathRows.length === 1 && row !== undefined && !mayBeCut(row)
    ? { tool, action, what: unwrap(row) }
    : { tool, action: 'other', what: pathRows.join('\n') || undefined };
}

/** What a Claude dialog is about, from its title and the rows between the title and the question. */
function claudeSubject(
  title: string | undefined,
  body: readonly string[],
  below: readonly string[],
  rawBody: readonly string[],
  pathRows: readonly string[],
): Subject {
  switch (title?.toLowerCase()) {
    case 'read file':
      return pathSubject('Read', 'read', pathRows, row => row.replace(/^Read\((.*)\)$/u, '$1'));
    case 'edit file':
      return pathSubject('Edit', 'edit', pathRows);
    case 'create file':
      return pathSubject('Write', 'create', pathRows);
    case 'overwrite file':
      // A Write on a file that is there already: never `create`, which would say that nothing is lost.
      return pathSubject('Write', 'edit', pathRows);
    case 'edit notebook':
      return pathSubject('NotebookEdit', 'edit', pathRows);
    case 'fetch': {
      // Every argument row (the address, the prompt) stands on the card; one that is cut, folded or missing leaves only Deny.
      const read = readFetch(rawBody);
      return read.sure
        ? { tool: 'WebFetch', action: 'fetch', what: read.what }
        : { tool: 'WebFetch', action: 'fetch', detail: fitRows(read.raw, LIMITS.detail) || undefined };
    }
    case 'tool use': {
      // The call and EVERY argument stand on the card, in order; the server's own line is named as the server's. Anything
      // cut, folded or not understood: no `what`, and the rows as they stand (a call is allowed on what it GETS).
      const read = readToolUse(rawBody);
      const tool = read.mcp ? 'MCP' : 'Tool';
      return read.sure
        ? { tool, action: 'use', what: read.what, detail: read.detail }
        : {
            tool,
            action: 'use',
            detail:
              fitRows(read.severalLines === true ? [SEVERAL_LINES, ...read.raw] : read.raw, LIMITS.detail) || undefined,
          };
    }
    case 'exit plan mode?':
      return { tool: 'Plan', action: 'exit-plan', detail: below[0] };
    case undefined:
      // No title: nobody can say what is asked, so it is the deny-only case.
      return { tool: 'Tool', action: 'run' };
    default:
      // A title nobody has a reading for: every row as it stands (it is only ever denied).
      return { tool: title as string, action: 'other', what: body.join('\n') || undefined };
  }
}

/** Claude draws "↑ N more lines" under the choices when its box is taller than the pane: part of the dialog is out of sight. */
const MORE_LINES = /^↑\s*\d+\s+more\s+lines?$/iu;

/** A dialog nobody can read whole: a run with no `what` (deny-only) and the last rows above its question as they stand. */
function unreadSubject(lines: readonly string[], questionAt: number, note?: string): Subject {
  const rowsAbove = lines
    .slice(0, questionAt)
    .map(bare)
    .filter(text => text !== '')
    .slice(-UNREAD_TAIL_ROWS);
  return {
    tool: 'Tool',
    action: 'run',
    detail: fitRows(note === undefined ? rowsAbove : [note, ...rowsAbove], LIMITS.detail) || undefined,
  };
}

/**
 * The nearest rule above the question in reach, or -1. `strict`: only a RAW row from column 0 counts (no gutter, no indent), because
 * every row of a command is drawn further in and could otherwise print a rule of its own.
 */
function ruleAbove(lines: readonly string[], questionAt: number, strict: boolean): number {
  for (let index = questionAt; index >= Math.max(0, questionAt - HEADER_REACH_LINES); index -= 1) {
    const line = lines[index] as string;
    if (strict ? RULE.test(line.trimEnd()) : RULE.test(bare(line))) return index;
  }
  return -1;
}

/**
 * The question of the dialog above its first choice. Codex's may be broken over two rows (a narrow pane: joined) and sits
 * further up when a long command is listed between. `count` is how many questions the reach holds: a command that prints a
 * dialog of its own makes more than one, and `top` is the highest.
 */
function findQuestion(
  lines: readonly string[],
  first: number,
  codex: boolean,
):
  | {
      readonly at: number;
      /** The question's first row: a narrow pane breaks Claude's question over up to three rows, `at` is the last. */
      readonly start: number;
      readonly text: string;
      readonly count: number;
      readonly top: number;
      readonly anchored: boolean;
      /** No question was read, yet the frame is a tool dialog (a dashed rule above, "tab to amend" below): only Deny. */
      readonly unread?: true;
      /** For an unread frame: the rows from here to the choices are the question's, so the countdown is folded out of them. */
      readonly foldFrom?: number;
    }
  | undefined {
  const reach = codex ? CODEX_QUESTION_REACH_LINES : QUESTION_REACH_LINES;
  let found: { at: number; start: number; text: string } | undefined;
  let count = 0;
  let top = -1;
  for (let index = first - 1; index >= Math.max(0, first - reach); index -= 1) {
    const row = bare(lines[index] as string);
    let text = QUESTION.test(row) ? row : undefined;
    let start = index;
    if (text === undefined && !codex && found === undefined) {
      // Claude's countdown, in the question row NEAREST the choices only (a row above that reads like one is the command's).
      const folded = row.replace(AUTO_REFUSE, '');
      if (QUESTION.test(folded)) text = folded;
    }
    if (text === undefined && codex && row !== '') {
      let before = index - 1;
      while (before >= 0 && bare(lines[before] as string) === '') before -= 1;
      const joined = before < 0 ? '' : `${bare(lines[before] as string)} ${row}`;
      if (QUESTION.test(joined)) text = joined;
    }
    if (text === undefined && !codex && row !== '') {
      // A narrow pane breaks Claude's question over rows ("Do you want to overwrite" / "permit-over.txt?"): joined, up to three
      // rows that touch each other, and never across an empty row.
      const parts = [row];
      for (let before = index - 1; before >= 0 && parts.length < QUESTION_ROWS; before -= 1) {
        const earlier = bare(lines[before] as string);
        if (earlier === '') break;
        parts.unshift(earlier);
        // (A countdown broken over two rows is folded out of the NEAREST joined question as well.)
        const joined = found === undefined ? parts.join(' ').replace(AUTO_REFUSE, '') : parts.join(' ');
        if (QUESTION.test(joined)) {
          text = joined;
          start = before;
          break;
        }
      }
    }
    if (text === undefined) continue;
    found ??= { at: index, start, text };
    count += 1;
    top = start;
  }
  if (found === undefined) return undefined;
  // Every row of a command is drawn indented, so nothing of it stands in column 0: a question is believed only when a RAW row in
  // column 0 stands above it in reach (Codex's own "• Running …" line). A command longer than the screen can push the real head
  // out and print a harmless dialog of its own; with no such row the question may be that one.
  const anchored = lines.slice(Math.max(0, first - reach), top).some(line => line.trim() !== '' && !/^\s/u.test(line));
  return { ...found, count, top, anchored };
}

/** The rows with the countdown folded out from `from` on (the unread question's rows). */
const foldedFrom = (lines: readonly string[], from: number): string[] =>
  lines.map((row, index) => (index >= from ? row.replace(AUTO_REFUSE, '') : row));

/**
 * A Claude frame whose question was NOT read, though it is a tool dialog all the same: a dashed rule over the choices, or "tab to
 * amend" under them. Never a general dialog (its rows would run together and "Yes" be offered): the rows above the choices stand as
 * the question, and the person can only Deny.
 */
function unreadFrame(lines: readonly string[], first: number): ReturnType<typeof findQuestion> {
  const fenced = lines.slice(Math.max(0, first - QUESTION_REACH_LINES), first).some(line => FENCE.test(bare(line)));
  const amend = lines.slice(first).some(line => TAB_TO_AMEND.test(bare(line)));
  if (!fenced && !amend) return undefined;
  const rows: string[] = [];
  for (let index = first - 1; index >= 0 && rows.length < QUESTION_ROWS; index -= 1) {
    const text = bare(lines[index] as string);
    if (text === '' || FENCE.test(text)) break;
    rows.unshift(text);
  }
  return {
    at: first,
    start: first,
    text: rows.join(' ').replace(AUTO_REFUSE, '') || 'Do you want to proceed?',
    foldFrom: first - rows.length,
    count: 1,
    top: first,
    anchored: true,
    unread: true,
  };
}

/**
 * Codex's own list: a row with its single-letter hint, and no Claude cursor. The hint alone is not proof: a Claude row repeats the
 * command ("don't ask again for: rm x # (y)"), and a command may end in anything. The cursor is drawn by the program itself.
 */
const asksCodex = (rows: readonly Row[]): boolean =>
  rows.some(row => CODEX_HINT.test(row.label)) && !rows.some(row => row.claudeCursor);

/** The dialogs that show a file's new text under its path, between two fences. */
const EDIT_TITLE = /^(?:(?:edit|create|overwrite) file|edit notebook)$/iu;

/**
 * The RAW rows of a Claude dialog that a card's text is made from: all of them, but of an edit only those above its first fence (the
 * diff's own lines are on no card).
 * Raw, because a row that is trimmed, or an address cut at a blank, loses the very character that is looked for.
 */
function shownRows(
  lines: readonly string[],
  top: number,
  questionAt: number,
  title: string | undefined,
): readonly string[] {
  const rows = lines.slice(top, questionAt);
  const fence = EDIT_TITLE.test(title ?? '') ? rows.findIndex(line => FENCE.test(bare(line))) : -1;
  return fence < 0 ? rows : rows.slice(0, fence);
}

/** What a Codex approval is about, from its question and the rows around it. */
function codexSubject(
  question: string,
  above: readonly string[],
  below: readonly string[],
  command: CodexCommandReading,
): Subject {
  const lower = question.toLowerCase();
  const reason = after(below, /^Reason:\s*(.*)$/u);
  // A command is named only when it is WHOLE on the card: otherwise no `what`, and every row as it stands.
  if (lower.includes('run the following command'))
    return command.sure === true
      ? { tool: 'Shell', action: 'run', what: command.command, detail: command.reason }
      : { tool: 'Shell', action: 'run', detail: fitRows(command.raw, LIMITS.detail) || undefined };
  if (lower.includes('make the following edits')) {
    const changed = after(above, /^•\s+(?:Added|Edited|Updated|Deleted|Modified)\s+(.+?)(?:\s+\(.*\))?$/u);
    return { tool: 'Edit', action: 'edit', what: after(below, /^Destination:\s*(.*)$/u) ?? changed, detail: reason };
  }
  if (lower.includes('grant these permissions')) return { tool: 'Permissions', action: 'other', detail: reason };
  return { tool: 'Codex', action: 'other', what: below[0], detail: reason };
}

/**
 * The permission prompt this frame is parked on, or `undefined` when it shows none.
 *
 * Everything a person decides on is in the result; `id` is a digest of exactly that, so a prompt that
 * changed on screen — another command, another file, other choices — is a different id.
 */
export function parsePermissionPrompt(pane: string): PermissionRequest | undefined {
  const lines = pane.replaceAll('\r\n', '\n').trimEnd().split('\n');
  const found0 = choiceRows(lines, Math.max(0, lines.length - OPTION_WINDOW_LINES));
  if (found0 === undefined) return undefined;
  const { rows, textInBox } = found0;
  const first = (rows[0] as Row).index;

  const harness: Harness = asksCodex(rows) ? 'codex' : 'claude-code';
  const found =
    findQuestion(lines, first, harness === 'codex') ?? (harness === 'codex' ? undefined : unreadFrame(lines, first));
  if (found === undefined) return undefined;
  const questionAt = found.at;
  // Where Claude's question begins: a narrow pane breaks it over rows, every row above it is the dialog's.
  const qTop = harness === 'codex' ? questionAt : found.start;
  const question = found.text;
  if (NOT_A_TOOL_PERMISSION.some(marker => question.toLowerCase().includes(marker))) return undefined;
  const meaningful = (line: string): boolean => {
    const text = bare(line);
    return text !== '' && !FENCE.test(text) && !text.startsWith('Tip:') && text !== BASH_APPROVAL_NOTICE;
  };
  const below = lines
    .slice(questionAt + 1, first)
    .filter(meaningful)
    .map(bare);
  // Every row between the question and the choices as it stands (a Codex command's rows among them), none left out. More than
  // one question in reach means the rows between may be printing a dialog of their own: they are read from the first.
  const rawBelow = lines
    .slice((found.count > 1 ? found.top : questionAt) + 1, first)
    .map(bare)
    .filter(text => text !== '');

  const bash = harness === 'codex' || found.unread === true ? undefined : bashSubject(lines, qTop);
  let subject: Subject;
  if (found.unread === true) {
    subject = unreadSubject(foldedFrom(lines, found.foldFrom ?? first), qTop);
  } else if (bash !== undefined) {
    subject = bash;
  } else if (harness === 'codex') {
    subject =
      found.count > 1 || !found.anchored || lines.slice(questionAt, first).some(hasHidden)
        ? // several questions in reach, none with a column-0 row above it, or a character nobody sees: whatever kind it says it is, nobody can tell
          { tool: 'Shell', action: 'run', detail: fitRows(rawBelow, LIMITS.detail) || undefined }
        : codexSubject(
            question,
            lines.slice(Math.max(0, questionAt - 6), questionAt).map(bare),
            below,
            readCodexCommand(rawBelow),
          );
  } else {
    let rule = ruleAbove(lines, questionAt, true);
    // The plan dialog's own rule is drawn 1 in and its title IS its question: it keeps the reading it has by its question.
    if (rule < 0 && question.toLowerCase() === 'exit plan mode?') rule = ruleAbove(lines, questionAt, false);
    // NO RULE in reach: the title may have scrolled out, so nobody can say what is asked (a command's own first line is no
    // title). It is the deny-only case — a run with no `what`, the rows above the question as they stand.
    if (rule < 0) {
      subject = unreadSubject(lines, qTop);
    } else {
      const top = rule + 1;
      const shown = [...lines.slice(top, qTop).map(bare), question].filter(text => text !== '');
      const dialog = shown.filter(meaningful);
      // A lone question is no title — except the plan dialog's, whose title IS its question.
      const title = dialog[0] === question && question.toLowerCase() !== 'exit plan mode?' ? undefined : dialog[0];
      // The plan dialog's title IS its question, so nothing sits between them.
      const body = dialog.slice(1, title === question ? 1 : -1);
      // The raw rows between the title and the question (indent and empty rows kept): what a tool call GETS is read off these.
      const titleAt = lines.findIndex((line, index) => index >= top && index < qTop && meaningful(line));
      const rawBody = titleAt < 0 ? [] : lines.slice(titleAt + 1, qTop);
      // A character nobody sees: the card would show something else than what is asked.
      const shownRaw = shownRows(lines, top, qTop, title);
      const written = shownRaw.some(hasWrittenInvisible);
      subject =
        written || shownRaw.some(hasHidden)
          ? unreadSubject(lines, qTop, written ? INVISIBLE_SENTENCE : undefined)
          : claudeSubject(
              title,
              body,
              below,
              rawBody,
              pathRowsOf(lines, top, qTop, EDIT_TITLE.test(title ?? ''), meaningful),
            );
    }
  }

  // A box taller than the pane (Claude says so under the choices): part of the dialog is not in sight, so nothing is named.
  if (harness !== 'codex' && lines.slice(first).some(line => MORE_LINES.test(bare(line))))
    subject = unreadSubject(lines, qTop);

  const options: PermissionOption[] = rows.map(row => {
    const label = clip(row.label.replace(KEY_HINT, '').trim(), LIMITS.label);
    return { number: row.number, label, kind: optionKind(label) };
  });
  const marked = rows.filter(row => row.cursor);
  const request = {
    harness,
    tool: clip(subject.tool, LIMITS.tool),
    action: subject.action,
    ...(subject.what === undefined ? {} : { what: clip(subject.what, LIMITS.what) }),
    ...(subject.detail === undefined ? {} : { detail: clip(subject.detail, LIMITS.detail) }),
    question: clip(question, LIMITS.question),
    options,
    // Part of what the id digests: the same question with its box cleared is the ordinary question, with its own id.
    ...(textInBox ? { blockedBy: 'text-in-box' as const } : {}),
  };
  return {
    id: promptDigest(JSON.stringify(request)),
    ...request,
    // The row the cursor is on ONLY when exactly one row shows it: no marker, or two, is an UNKNOWN selection, never row 1.
    ...(marked.length === 1 ? { selected: (marked[0] as Row).number } : {}),
  };
}

/** The arrow presses that take a cursor on row `from` to row `to`; none when it is already there. */
export function cursorKeys(from: number, to: number): FormKey[] {
  const distance = to - from;
  return Array.from({ length: Math.abs(distance) }, (): FormKey => (distance > 0 ? 'Down' : 'Up'));
}

/**
 * The presses that answer `request` with `answer`: the arrow keys that put the cursor on the chosen row, then the Enter
 * that confirms it. A refusal is Escape alone: the harness's own `(esc)`, which stops the tool and leaves the agent at
 * its prompt.
 *
 * ARROWS, NOT THE DIGIT. A ferret's pane is driven through Ferrets' form seam, whose key set is closed (`FORM_KEYS`: no
 * digit, no `y`), so a choice is made the way the dialogs' are: move the cursor, then the CALLER reads the pane again
 * and presses Enter only when the very same prompt shows the cursor on the chosen row. That check is what makes the Enter
 * safe — a prompt that was answered or replaced while the cursor moved is never confirmed.
 */
export function permissionAnswerKeys(
  request: PermissionRequest,
  answer: { readonly kind: 'choice'; readonly number: number } | { readonly kind: 'deny' },
): { readonly moves: FormKey[]; readonly confirm: FormKey } | undefined {
  // A question the box holds back takes no key at all: its Escape would go into the person's half-written text.
  if (request.blockedBy !== undefined) return undefined;
  if (answer.kind === 'deny') return { moves: [], confirm: 'Escape' };
  // No fallback: a cursor that was not positively read is not row 1, and an Enter on it could confirm any row.
  if (request.selected === undefined) return undefined;
  const chosen = request.options.find(option => option.number === answer.number);
  // A command not known WHOLE can only be denied, whatever the page asks for.
  if (chosen === undefined || (chosen.kind !== 'deny' && commandNotWhole(request))) return undefined;
  return { moves: cursorKeys(request.selected, answer.number), confirm: 'Enter' };
}

/**
 * The permission prompt a frame is parked on, in one line — what a send that cannot land reports as
 * blocking it — or `undefined` when it shows none.
 */
export function paneBlockingPermission(pane: string): string | undefined {
  const request = parsePermissionPrompt(pane);
  if (request === undefined) return undefined;
  const about = request.what === undefined ? request.tool : `${request.tool} ${request.what.split('\n')[0]}`;
  return clip(`Permission prompt — ${about}: ${request.question}`, 200);
}

/** The harness as the runner's look and Ferrets' state document spell it (`claude`, `codex`), which is what their id digests. */
const recordedHarness = (harness: string): string => (harness === 'claude-code' ? 'claude' : harness);

/**
 * The id the runner's own look gives THE SAME prompt, which is the id Ferrets records and the app's card answers with.
 * A runner reads the screen without this plugin and spells the harness as the state document does (`claude`), and the
 * id is a digest of that spelling, so the same prompt has two ids. An answer may name either; both mean this prompt.
 * Rebuilt from the fields a person decides on, in the order the digest was taken.
 */
export function recordedPermissionId(request: PermissionRequest): string {
  const { id: _id, harness, selected: _selected, ...rest } = request;
  return promptDigest(JSON.stringify({ harness: recordedHarness(harness), ...rest }));
}
