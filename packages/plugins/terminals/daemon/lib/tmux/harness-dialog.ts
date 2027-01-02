import type { Harness } from '../protocol/harness.ts';
import type { HarnessDialog, HarnessDialogKind, HarnessDialogOption } from '../protocol/harness-dialog.ts';
import { parsePermissionPrompt, promptDigest } from './permission-prompt.ts';

/**
 * THE HARNESS'S OWN DIALOG A PANE IS PARKED ON, read off its visible frame as data.
 *
 * Apart from tool permissions (`./permission-prompt.ts`), both harnesses stop on screens of their own
 * and wait: Codex's "Hooks need review", "Update available" and sign-in screen, Claude's "New MCP
 * server found in this project" and "Settings Error". Read off real panes of Codex 0.145.0, 0.156.1 and
 * 0.163.0 and Claude Code 2.1.220 and 2.1.281 (`tests/fixtures/harness-dialogs/`), they share one shape:
 *
 *   a header block (title, then what it says) · a list of rows with a cursor on one · a key-hint footer
 *   ("enter confirm · esc skip", "Press enter to continue", "Enter to confirm · Esc to cancel")
 *
 * as the LAST thing on screen. Rows are read by where their label starts — the cursor row fixes the
 * column — because Claude 2.1.281 draws some lists without digits; a line indented to or past that
 * column under a numbered row is that row's description ("Pay for what you use").
 *
 * RECOGNITION IS STRICT where a false match costs something: the footer must be the frame's last
 * line and must name Enter or Esc, and a tool-permission prompt is never read as a dialog. A dialog
 * this module does not name is still read, as `other`, because a session parked on an unknown screen
 * must never sit there with nobody told.
 *
 * PURE AND TOTAL: a frame in, a dialog or `undefined` out.
 */

/** How far up from the bottom of the frame a dialog may reach. */
const WINDOW_LINES = 40;

/** How many lines a dialog's header may run to above its rows. */
const HEADER_LINES = 16;

/** One row: indent, an optional cursor, an optional digit, the label. */
const ROW = /^(\s*)(?:([>›❯»▌])\s*)?(?:([1-9])[.)]\s+)?(\S.*)$/u;

/**
 * A list longer than its window: Codex draws a lone arrow above or below the rows it shows (0.170.0). It is part of the
 * list, like a blank line. Unknown, it made an open list read as no dialog, and so as an idle prompt.
 */
const MORE_ROWS = /^\s*[↑↓]\s*$/u;

/** A key-hint footer: it names Enter or Esc, and what they do. */
const FOOTER =
  /^(?:press\s+)?(?:enter|esc|[a-z])\b.{0,90}\b(?:confirm|continue|select|skip|cancel|close|go back|review|exit)\b/iu;
const FOOTER_KEY = /\b(?:enter|esc)\b/iu;

/** The footer's word for Esc: `esc skip`, `esc to go back`, `Esc to cancel`. */
const ESCAPE_WORD = /\besc\s+(?:to\s+)?([a-z]+(?:\s+back)?)/iu;

/** Claude's full-width rule over a dialog. */
const RULE = /^\s*[─━]{20,}\s*$/u;

/** How far above the rows a rule may sit and still be the dialog's. */
const HEADER_REACH_LINES = 30;

/** Where a header block with no rule ends upward: a box's edge. */
const HEADER_EDGE = /^\s*[╭╰│]/u;

const LIMITS = { title: 300, body: 1200, label: 300, detail: 300 } as const;
const MAX_OPTIONS = 9;

const clip = (value: string, max: number): string => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

const blank = (line: string | undefined): boolean => line === undefined || line.trim() === '';

interface DialogRow {
  readonly index: number;
  readonly cursor: boolean;
  readonly label: string;
  detail?: string;
}

interface Row {
  readonly cursor: boolean;
  readonly digit: boolean;
  /** The column the label starts at. */
  readonly column: number;
  readonly label: string;
}

function rowOf(line: string): Row | undefined {
  const match = ROW.exec(line);
  if (match === null) return undefined;
  const label = match[4] as string;
  return {
    cursor: match[2] !== undefined,
    digit: match[3] !== undefined,
    column: line.length - label.length,
    label: label.trim(),
  };
}

/**
 * The rows above the footer: found from the cursor row outwards, every row starting its label at the
 * cursor row's column. Blank lines may separate rows (Codex's sign-in screen) but not end the list.
 */
function dialogRows(
  lines: readonly string[],
  from: number,
  footer: number,
): { rows: DialogRow[]; top: number } | undefined {
  let cursorAt = -1;
  for (let index = footer - 1; index >= from; index -= 1) {
    if (rowOf(lines[index] as string)?.cursor === true) {
      cursorAt = index;
      break;
    }
  }
  if (cursorAt < 0) return undefined;
  const anchor = rowOf(lines[cursorAt] as string) as Row;
  const numbered = anchor.digit;
  const kindOf = (line: string): 'row' | 'detail' | 'blank' | 'other' => {
    if (blank(line) || MORE_ROWS.test(line)) return 'blank';
    const row = rowOf(line) as Row;
    if (numbered ? row.digit && row.column === anchor.column : row.column === anchor.column && !row.digit) return 'row';
    const indent = line.length - line.trimStart().length;
    return indent >= anchor.column + (numbered ? 0 : 1) ? 'detail' : 'other';
  };
  // Everything between the cursor row and the footer belongs to the list.
  for (let index = cursorAt + 1; index < footer; index += 1)
    if (kindOf(lines[index] as string) === 'other') return undefined;
  // Upwards: rows and their details, across single blank lines, until anything else.
  let top = cursorAt;
  for (let index = cursorAt - 1; index >= from; index -= 1) {
    const kind = kindOf(lines[index] as string);
    if (kind === 'other') break;
    if (kind === 'row') top = index;
  }
  const rows: DialogRow[] = [];
  for (let index = top; index < footer; index += 1) {
    const line = lines[index] as string;
    const kind = kindOf(line);
    if (kind === 'row') {
      const row = rowOf(line) as Row;
      rows.push({ index, cursor: row.cursor, label: row.label });
    } else if (kind === 'detail') {
      const last = rows.at(-1) as DialogRow;
      last.detail = last.detail === undefined ? line.trim() : `${last.detail} ${line.trim()}`;
    }
  }
  if (rows.length > MAX_OPTIONS) return undefined;
  return { rows, top };
}

/**
 * The header above `top`. Under a full-width rule — Claude draws one over every dialog — it is every
 * line between the rule and the rows, blank runs and all ("Settings Error" spaces its paragraphs out).
 * With no rule in reach, it runs up to a box's edge or two blank lines in a row.
 */
function headerAbove(lines: readonly string[], from: number, top: number): string[] {
  for (let index = top - 1; index >= Math.max(from, top - HEADER_REACH_LINES); index -= 1) {
    const line = lines[index] as string;
    if (RULE.test(line))
      return lines
        .slice(index + 1, top)
        .filter(text => !blank(text))
        .slice(0, HEADER_LINES)
        .map(text => text.trim());
    if (HEADER_EDGE.test(line)) break;
  }
  let index = top - 1;
  while (index >= from && blank(lines[index])) index -= 1;
  const header: string[] = [];
  let blanks = 0;
  for (; index >= from && header.length < HEADER_LINES; index -= 1) {
    const line = lines[index] as string;
    if (HEADER_EDGE.test(line)) break;
    if (blank(line)) {
      blanks += 1;
      if (blanks >= 2) break;
      continue;
    }
    blanks = 0;
    header.unshift(line.trim());
  }
  return header;
}

/** Claude's "You've hit your org's monthly spend limit" notice, which sits above the dialog's rule. */
const LIMIT_NOTICE = /^you['’]ve hit your\b.*\blimit\b/iu;

/** How far above the rows the notice may sit. */
const NOTICE_REACH_LINES = 14;

/**
 * Claude's `/rate-limit-options` dialog is recognised by its ROWS: its title ("What do you want to do?")
 * is generic, but no other dialog offers to wait for a limit to reset or to ask an admin for more usage.
 */
function isUsageLimitDialog(rows: readonly DialogRow[]): boolean {
  return (
    rows.some(row => /\bwait for (?:the )?limit to reset\b/iu.test(row.label)) &&
    rows.some(row => /\bask your admin\b|\bwait here, then continue\b/iu.test(row.label))
  );
}

/** The "You've hit your … limit" notice above the dialog, wrapped lines joined, or `undefined`. */
function limitNotice(lines: readonly string[], top: number): string | undefined {
  for (let index = top - 1; index >= Math.max(0, top - NOTICE_REACH_LINES); index -= 1) {
    const text = (lines[index] as string).replace(/^\s*⎿\s*/u, '').trim();
    if (!LIMIT_NOTICE.test(text)) continue;
    const parts = [text];
    for (let next = index + 1; next < top && !blank(lines[next]) && !RULE.test(lines[next] as string); next += 1)
      parts.push((lines[next] as string).trim());
    return parts.join(' ');
  }
  return undefined;
}

/** Which dialog a header shows, and the line that is its title. */
const KINDS: readonly { readonly kind: HarnessDialogKind; readonly marker: RegExp }[] = [
  { kind: 'hooks-review', marker: /^hooks need review$/iu },
  { kind: 'update', marker: /update available/iu },
  { kind: 'sign-in', marker: /^welcome to codex\b/iu },
  { kind: 'usage-limit', marker: /^usage limit reached$/iu },
  { kind: 'mcp-servers', marker: /^new mcp servers? found\b/iu },
  { kind: 'settings-error', marker: /^settings error$/iu },
  // Codex from 0.156 titles its folder screens "Folder access": the trust question, and the restricted
  // opening of a folder its config marks untrusted.
  {
    kind: 'directory-trust',
    marker: /do you trust the contents of this directory|quick safety check|do you trust the files|^folder access$/iu,
  },
];

/** Whether choosing `label` in a `kind` dialog trusts something to run. */
function grantsTrust(kind: HarnessDialogKind, label: string): boolean {
  const lower = label.toLowerCase().replaceAll('’', "'");
  if (kind === 'mcp-servers') return lower.startsWith('use this');
  if (kind === 'directory-trust') return /^(?:yes|trust and continue)\b/u.test(lower);
  // Every other dialog: a row that says it trusts, unless it says it does not.
  return /\btrust/u.test(lower) && !/\bwithout\b|\bnot\b|n't\b|^no\b/u.test(lower);
}

/** Codex marks its cursor `›` or `>`; Claude `❯`. */
const harnessOf = (cursorLine: string): Harness => (cursorLine.includes('❯') ? 'claude' : 'codex');

/** Codex's hook list, which "Review hooks" opens: a table, not a choice list. Esc closes it. */
function hooksList(lines: readonly string[], footer: string): HarnessDialog | undefined {
  if (!/\besc close\b/iu.test(footer)) return undefined;
  const at = lines.findIndex(
    (line, index) => line.trim() === 'Hooks' && /^lifecycle hooks from config/iu.test(lines[index + 1]?.trim() ?? ''),
  );
  if (at < 0) return undefined;
  const warning = lines.slice(at + 2, at + 6).find(line => /hooks? needs? review/iu.test(line));
  const dialog = {
    harness: 'codex' as const,
    kind: 'hooks-list' as const,
    title: 'Hooks',
    ...(warning === undefined ? {} : { body: clip(warning.trim(), LIMITS.body) }),
    options: [],
    escape: 'close',
  };
  return { id: promptDigest(JSON.stringify(dialog)), ...dialog };
}

/**
 * A Claude notice with no rows to choose: a title and a few paragraphs under the full-width rule, then the footer
 * "Enter to continue · Esc to close" ("Claude in Chrome", Claude Code 2.1.327). Nothing is selected, so it is answered by
 * its Esc alone. It is read by its SIGNATURE, not its shape: the notice's own title ({@link NOTICE_TITLE}) and its
 * exact footer ({@link NOTICE_FOOTER}), with no cursor, numbered row or composer glyph (a bare `❯` included) under the
 * rule. An editor or help frame that borrows the footer, a list, the idle composer or a bare footer is never one.
 */
/** The title of a Claude notice with no rows (2.1.327 draws "Claude in Chrome"); a new notice is added here, by its own words. */
const NOTICE_TITLE = /^claude in chrome$/iu;

/** That notice's footer, whole: a footer that only names Enter and Esc is not it. */
const NOTICE_FOOTER = /^\s*enter to continue \u00B7 esc to close\s*$/iu;

/** A composer or cursor glyph at the start of a line, bare or not: the idle prompt is never a notice's paragraph. */
const COMPOSER_GLYPH = /^\s*[\u276F\u203A>]/u;

function noticeDialog(lines: readonly string[], footerAt: number, footer: string): HarnessDialog | undefined {
  const closer = ESCAPE_WORD.exec(footer)?.[1]?.toLowerCase();
  if (closer === undefined || !NOTICE_FOOTER.test(footer)) return undefined;
  let rule = -1;
  for (let index = footerAt - 1; rule < 0 && index >= Math.max(0, footerAt - HEADER_REACH_LINES); index -= 1)
    if (RULE.test(lines[index] as string)) rule = index;
  if (rule < 0) return undefined;
  const under = lines.slice(rule + 1, footerAt);
  const header = under.filter(line => !blank(line)).map(line => line.trim());
  if (header.length < 2 || !NOTICE_TITLE.test(header[0] as string)) return undefined;
  if (under.some(line => COMPOSER_GLYPH.test(line) || rowOf(line)?.cursor === true || rowOf(line)?.digit === true))
    return undefined;
  const dialog = {
    harness: 'claude' as const,
    kind: 'other' as const,
    title: clip(header[0] as string, LIMITS.title),
    body: clip(header.slice(1).join('\n'), LIMITS.body),
    options: [],
    escape: closer,
  };
  return { id: promptDigest(JSON.stringify(dialog)), ...dialog };
}

/**
 * A full page with one answer, "Enter to continue" (Claude Code 2.1.353's auto-mode notice for a login that is not
 * Anthropic's own: it blocks at the first command it must check). There is no list and no cursor: the page is its words
 * under the full-width rule and a footer that is, WHOLE, `enter to continue` and perhaps `· esc to cancel` (or `close`). It
 * is read by its SHAPE, strictly: the footer is the frame's last line and exactly that line, the nearest full-width rule
 * sits above it, and between them are at least two lines of words with no composer glyph, cursor row or numbered row. A
 * message that only quotes the footer is never it (a live conversation has its composer under any quote), and an editor
 * or help frame that borrows the footer shows a list or a composer. The words are joined on single spaces, so the same
 * page wrapped at 80 or 120 columns is the same dialog; the title is its first sentence, the body the rest.
 *
 * Its one answer is Continue: Enter, which is where the cursor already is (`selected` 1). A person decides, because
 * the page speaks about billing: no Warden rule names it (`dialog-rules.ts`).
 */
const CONTINUE_FOOTER = /^\s*enter to continue(?:\s\u00B7\s(?:esc to (?:cancel|close)))?\s*$/iu;

function fullPageNotice(lines: readonly string[], footerAt: number, footer: string): HarnessDialog | undefined {
  if (!CONTINUE_FOOTER.test(footer)) return undefined;
  let rule = -1;
  for (let index = footerAt - 1; rule < 0 && index >= Math.max(0, footerAt - HEADER_REACH_LINES); index -= 1)
    if (RULE.test(lines[index] as string)) rule = index;
  if (rule < 0) return undefined;
  const under = lines.slice(rule + 1, footerAt);
  const words = under.filter(line => !blank(line)).map(line => line.trim());
  if (words.length < 2) return undefined;
  if (under.some(line => COMPOSER_GLYPH.test(line) || rowOf(line)?.cursor === true || rowOf(line)?.digit === true))
    return undefined;
  const text = words.join(' ').replace(/\s+/gu, ' ');
  const end = /[.!?](?=\s|$)/u.exec(text);
  const title = end === null ? text : text.slice(0, end.index + 1);
  const rest = text.slice(title.length).trim();
  const closer = ESCAPE_WORD.exec(footer)?.[1]?.toLowerCase();
  const dialog = {
    harness: 'claude' as const,
    kind: 'other' as const,
    title: clip(title, LIMITS.title),
    ...(rest === '' ? {} : { body: clip(rest, LIMITS.body) }),
    options: [{ number: 1, label: 'Continue', grantsTrust: false }],
    ...(closer === undefined ? {} : { escape: closer }),
  };
  return { id: promptDigest(JSON.stringify(dialog)), ...dialog, selected: 1 };
}

/**
 * A SCREEN ONE OF CLAUDE'S OWN COMMANDS OPENED (`/cost`, `/config`, `/model`, `/mcp`, `/rewind`…). It stands where the input box
 * was, takes every key, and waits. Unread, it passed for an input box: the command echoed above it was "a draft", and the lit row
 * of `/mcp`, `/rewind` or `/tasks` was the grey hint of an EMPTY box, so the next message could be typed and entered into it.
 *
 * Like the notices it is read by its SIGNATURE, not its shape: key hints that end in `Esc to close`, `cancel` or `go back`, and
 * under the full-width rule one of the headings below, read off 23 commands of Claude Code 2.1.327 and 2.1.353. In a pane too
 * small for the heading there is no rule either, and then the arrow hints no other dialog has say it. A new screen is added by
 * its heading.
 *
 * Its rows are never offered as choices, for Enter changes a setting on one and rewinds the conversation on another: Esc is the
 * one answer. Only the rows of `/login` are answers, the ways to sign in, and its own list reader keeps them.
 */
const PANEL_TITLES: ReadonlySet<string> = new Set([
  'Settings',
  'Help',
  'Select model',
  'MCP servers',
  'Permissions',
  'Hooks',
  'Memory',
  'Theme',
  'Plugins',
  'Skills',
  'Background',
  'Resume session',
  'Export conversation',
  'Add directory to workspace',
  'Rewind',
  'Effort',
  'Login',
  'Sandbox',
  'Release notes',
  'Changelog',
]);

const PANEL_FOOTER = /(?:^|\s\u00B7\s)esc to (close|cancel|go back)$/iu;

/** The arrow hints of a panel whose heading has run off the top of the pane. */
const PANEL_ARROWS = /(?:^|\s\u00B7\s)\u2190\/\u2192 to (?:switch|adjust)\s\u00B7\s/iu;

/** How many rows of a narrow pane a panel's footer may be wrapped over. */
const PANEL_FOOTER_ROWS = 4;

/** The one panel whose rows are answers. */
const PANEL_OF_CHOICES = 'Login';

/** What a panel is called when its heading cannot be seen. */
const PANEL_UNNAMED = 'A screen of Claude Code';

function commandPanel(lines: readonly string[]): HarnessDialog | undefined {
  // The whole last paragraph: the tail of a wrapped question form's footer reads like a panel's.
  const top = lines.findLastIndex(line => blank(line) || RULE.test(line)) + 1;
  if (lines.length - top > PANEL_FOOTER_ROWS) return undefined;
  const footer = lines
    .slice(top)
    .map(line => line.trim())
    .join(' ');
  const closes = PANEL_FOOTER.exec(footer)?.[1]?.toLowerCase();
  if (closes === undefined) return undefined;
  const rule = lines.findLastIndex(line => RULE.test(line));
  const heading = lines
    .slice(rule + 1, top)
    .find(line => !blank(line))
    ?.trim()
    .split(/\s{2,}/u)[0];
  const title = rule < 0 ? PANEL_UNNAMED : heading;
  if (title === undefined || !(rule < 0 ? PANEL_ARROWS.test(footer) : PANEL_TITLES.has(title))) return undefined;
  const dialog = { harness: 'claude' as const, kind: 'other' as const, title, options: [], escape: closes };
  return { id: promptDigest(JSON.stringify(dialog)), ...dialog };
}

/**
 * The harness dialog this frame is parked on, or `undefined` when it shows none.
 *
 * Everything a person decides on is in the result; `id` is a digest of exactly that — not of where
 * the cursor is — so moving the cursor keeps the dialog, and another dialog is another id.
 */
export function parseHarnessDialog(pane: string): HarnessDialog | undefined {
  const all = pane.replaceAll('\r\n', '\n').trimEnd().split('\n');
  const lines = all.slice(Math.max(0, all.length - WINDOW_LINES));
  const panel = openPanel(pane, lines);
  if (panel !== undefined && panel.title !== PANEL_OF_CHOICES) return panel;
  return parseAnswerable(pane, lines) ?? panel;
}

/** The command's panel the pane shows; a tool's permission prompt has its own path, whatever its words. */
function openPanel(pane: string, lines: readonly string[]): HarnessDialog | undefined {
  const panel = commandPanel(lines);
  return panel === undefined || parsePermissionPrompt(pane) !== undefined ? undefined : panel;
}

/** Whether the pane shows a screen one of Claude's own commands opened ({@link commandPanel}): no box is there to read. */
export function paneShowsCommandPanel(pane: string): boolean {
  const all = pane.replaceAll('\r\n', '\n').trimEnd().split('\n');
  return openPanel(pane, all.slice(Math.max(0, all.length - WINDOW_LINES))) !== undefined;
}

/** A dialog read by its own rows or its own words: everything but a command's panel. */
function parseAnswerable(pane: string, lines: readonly string[]): HarnessDialog | undefined {
  const footerAt = lines.length - 1;
  const footer = (lines[footerAt] as string).trim();
  if (!FOOTER.test(footer) || !FOOTER_KEY.test(footer)) return undefined;
  if (parsePermissionPrompt(pane) !== undefined) return undefined;
  const list = hooksList(lines, footer);
  if (list !== undefined) return list;
  const info = noticeDialog(lines, footerAt, footer);
  if (info !== undefined) return info;
  const page = fullPageNotice(lines, footerAt, footer);
  if (page !== undefined) return page;

  const found = dialogRows(lines, 0, footerAt);
  if (found === undefined) return undefined;
  const header = headerAbove(lines, 0, found.top);
  if (header.length === 0) return undefined;
  const known = KINDS.map(({ kind, marker }) => ({ kind, at: header.findIndex(line => marker.test(line)) })).find(
    ({ at }) => at >= 0,
  );
  const usageLimit = known === undefined && isUsageLimitDialog(found.rows);
  const kind = usageLimit ? 'usage-limit' : (known?.kind ?? 'other');
  const titleAt = known?.at ?? 0;
  const notice = usageLimit ? limitNotice(lines, found.top) : undefined;
  const body = [...(notice === undefined ? [] : [notice]), ...header.slice(titleAt + 1)].join('\n').trim();
  const escapeWord = ESCAPE_WORD.exec(footer)?.[1]?.toLowerCase();
  const options: HarnessDialogOption[] = found.rows.map((row, index) => {
    const label = clip(row.label, LIMITS.label);
    return {
      number: index + 1,
      label,
      ...(row.detail === undefined ? {} : { detail: clip(row.detail, LIMITS.detail) }),
      grantsTrust: grantsTrust(kind, label),
    };
  });
  const cursor = found.rows.find(row => row.cursor) as DialogRow;
  const dialog = {
    harness: harnessOf(lines[cursor.index] as string),
    kind,
    title: clip(header[titleAt] as string, LIMITS.title),
    ...(body === '' ? {} : { body: clip(body, LIMITS.body) }),
    options,
    ...(escapeWord === undefined ? {} : { escape: escapeWord }),
  };
  return {
    id: promptDigest(JSON.stringify(dialog)),
    ...dialog,
    selected: found.rows.indexOf(cursor) + 1,
  };
}

/** The bytes a terminal sends for the keys an answer presses. */
export const DIALOG_KEYS = { up: '\u001b[A', down: '\u001b[B', enter: '\r', escape: '\u001b' } as const;

/**
 * The cursor moves that put `dialog`'s cursor on option `number`, or `undefined` when it has no such
 * option. Empty when the cursor is already there.
 *
 * ARROWS, NEVER THE DIGIT. Codex's hook review moves the cursor on a digit and waits for Enter; its
 * update prompt acts on the digit at once; Claude 2.1.281 draws some lists with no digits at all —
 * all measured on the fixtures' versions. Arrows then Enter mean the same thing on every one of them,
 * and the caller confirms the cursor landed before it presses Enter.
 */
export function dialogCursorMoves(dialog: HarnessDialog, number: number): string | undefined {
  if (dialog.selected === undefined || !dialog.options.some(option => option.number === number)) return undefined;
  const distance = number - dialog.selected;
  return (distance > 0 ? DIALOG_KEYS.down : DIALOG_KEYS.up).repeat(Math.abs(distance));
}

/** What the reader read of a dialog frame, for a caller that acts on exactly that frame: its title, row count and footer. */
export function readDialogFrame(
  pane: string,
): { readonly title: string; readonly options: number; readonly footer: string } | undefined {
  const dialog = parseHarnessDialog(pane);
  if (dialog === undefined) return undefined;
  const footer = (pane.replaceAll('\r\n', '\n').trimEnd().split('\n').at(-1) ?? '').trim();
  return { title: dialog.title, options: dialog.options.length, footer };
}

/**
 * The harness dialog a frame is parked on, in one line — what a send that cannot land reports as
 * blocking it — or `undefined` when it shows none.
 */
export function paneBlockingDialog(pane: string): string | undefined {
  const dialog = parseHarnessDialog(pane);
  return dialog === undefined ? undefined : clip(`Harness dialog — ${dialog.title}`, 200);
}

/**
 * The seven constants Claude Code 2.1.327 prints for an ended login, each matched WHOLE and case-insensitively (read
 * (R) from the bundle `.claude-unwrapped` by their minified names; the first was also measured (M) on real dead-login
 * panes). No optional tail and no bare form: a terse reply such as "Login expired." is prose, not this line.
 * MIRRORS `plugins/claude-code/daemon/lib/pane/harness-dialog.ts` (that plugin cannot be imported from here).
 */
const LOGIN_ENDED_WORDINGS: ReadonlySet<string> = new Set(
  [
    'Login reached its time limit · Please run /login', // QQr (R, M)
    'Login expired · Please run /login', // r$n (R)
    'OAuth token revoked · Please run /login', // hUr (R)
    'Not logged in · Please run /login', // M4n (R): a 401 whose source is claude.ai or a managed key
    'Authentication required · Sign in again to continue', // zQr (R)
    'Login expired · Run /login to sign in again, or re-authenticate your Anthropic profile', // iJr (R)
    'Failed to authenticate: this login reached its time limit · Sign in again to continue', // tJr (R)
  ].map(word => word.toLowerCase()),
);
const isLoginEndedMessage = (text: string): boolean => LOGIN_ENDED_WORDINGS.has(text.toLowerCase());

/** How many status-bar lines Claude draws under the composer (3 measured; room for a wrapped one). */
const STATUS_LINES = 6;

/** How many lines the composer itself may span between its two rules (it grows with a long draft). */
const COMPOSER_LINES = 12;

/** How many lines a wrapped message may run to. */
const MESSAGE_LINES = 3;

/** A conversation item's own head: Claude's `●` (assistant), `❯` (a prompt echo) or `⎿` (a result). */
const ITEM_HEAD = /^\s*[●❯⎿]/u;

/**
 * CLAUDE'S "THE LOGIN ENDED" LINE, read as the dialog kind `login-ended`. It is NOT a modal: Claude Code prints
 * `● Login reached its time limit · Please run /login` into the conversation, keeps the composer live, and answers every
 * message after it with the same line (read off four real dead-login ferret panes on this box, 2026-12-08).
 *
 * A HINT ONLY, and deliberately NOT part of {@link parseHarnessDialog}: that reader's result blocks a send
 * (`paneBlockingDialog`, the composer acts, the runner's `blockingOf`), and a live composer under an ended login must
 * keep accepting messages. Only the turn look (`./turn-look.ts`) reads this, so the session observer sees the hint
 * and delivery is untouched. Logins decides a login has ended from the login's own file, never from this frame.
 *
 * Free text is unsafe, so the frame must match all of:
 *
 *   1. the message is the WHOLE of the newest conversation item (a `●` line holding nothing but the message, wrapped
 *      continuation lines joined): a sentence that merely contains the words is never it;
 *   2. nothing follows that item but blank lines, then the composer's two full-width rules, the composer's own lines
 *      between them, and the status lines under them (at most {@link STATUS_LINES}).
 *
 * PURE AND TOTAL: a frame in, a dialog or `undefined` out.
 */
export function parseLoginEnded(pane: string): HarnessDialog | undefined {
  const all = pane.replaceAll('\r\n', '\n').trimEnd().split('\n');
  const lines = all.slice(Math.max(0, all.length - WINDOW_LINES));
  // Under the composer: status lines only, then the lower rule, the composer, the upper rule.
  const lower = lines.findLastIndex(line => RULE.test(line));
  if (lower < 0 || lines.length - 1 - lower > STATUS_LINES) return undefined;
  let upper = -1;
  for (let index = lower - 1; upper < 0 && index >= Math.max(0, lower - COMPOSER_LINES - 1); index -= 1)
    if (RULE.test(lines[index] as string)) upper = index;
  if (upper < 0) return undefined;
  // The newest item ends at the last non-blank line over the upper rule and starts at its `●` head.
  let end = upper - 1;
  while (end >= 0 && blank(lines[end])) end -= 1;
  if (end < 0) return undefined;
  let start = end;
  while (start > 0 && end - start < MESSAGE_LINES && !ITEM_HEAD.test(lines[start] as string)) start -= 1;
  if (!/^\s*●/u.test(lines[start] as string)) return undefined;
  const text = lines
    .slice(start, end + 1)
    .map(line => line.trim())
    .join(' ')
    .replace(/^●\s*/u, '')
    .replace(/\s+/gu, ' ');
  if (!isLoginEndedMessage(text)) return undefined;
  // No row to choose and no modal to close: Esc on the live composer does nothing, and the schema wants a way out.
  const dialog = {
    harness: 'claude' as const,
    kind: 'login-ended' as const,
    title: clip(text, LIMITS.title),
    options: [],
    escape: 'dismiss',
  };
  return { id: promptDigest(JSON.stringify(dialog)), ...dialog };
}
