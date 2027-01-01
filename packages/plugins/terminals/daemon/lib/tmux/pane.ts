import { recordedFamilyOfKey } from '@ferretry/core-ferrets/contract';
import { boxStandsLast, isMenuRow, withEmptyBox } from '@ferretry/std/claude-box';
import { COMPACTING_LINE } from '@ferretry/std/compaction-line';
import type { PaneActivity, PaneMetadata, PaneState } from './contracts.ts';
import { parseHarnessDialog } from './harness-dialog.ts';
import { parsePermissionPrompt } from './permission-prompt.ts';
import { themePickerShown } from './startup.ts';

/**
 * Screens a harness shows BEFORE it will accept any input.
 *
 * Every entry is a modal the pane sits on until somebody answers it, and a pane sitting on one is
 * not ready no matter where its cursor is. The list arrived here narrowed to three markers, and the
 * three that survived were the three that happen not to render a prompt-shaped line — so a pane
 * parked on a theme picker or a sign-in screen read as READY and the daemon typed a turn brief into
 * it.
 *
 * `startup.ts` answers the subset whose affirmative path is known; the rest still belong here,
 * because "cannot be answered automatically" and "is not ready" are different facts.
 */
const STARTUP_BLOCKERS = [
  'do you trust the contents of this directory',
  'trust this folder? codex can',
  'opening will not change saved trust',
  'do you trust the files',
  'quick safety check: is this a project you created or one you trust',
  'yes, i trust this folder',
  'press enter to continue',
  'choose the text style',
  'select theme',
  'yes, i accept',
  'no, exit',
  'invalid api key',
  'detected a custom api key',
  'do you want to use this api key',
  'sign in',
  'log in',
  // One-shot dialogs Claude can raise once it is up. Each draws a `❯ <choice>` row that reads as a
  // prompt line, so without these the daemon typed a message straight into the dialog.
  'make auto mode your default permission mode?',
  'switch your default effort to',
  'try the new fullscreen renderer?',
];

/**
 * The harness dialogs a session can sit on with NOBODY told why, each with the words a person is
 * shown for it. Every marker is the dialog's own title or question, never a word that ordinary agent
 * output could contain — this is read on every turn-watch tick, and a false match would turn a
 * working agent into "needs input".
 */
const BLOCKING_PROMPTS: readonly { readonly marker: string; readonly says: string }[] = [
  { marker: 'make auto mode your default permission mode?', says: 'Make auto mode your default permission mode?' },
  { marker: 'switch your default effort to', says: 'Switch your default effort level?' },
  { marker: 'try the new fullscreen renderer?', says: 'Try the new fullscreen renderer?' },
  { marker: 'quick safety check: is this a project you created or one you trust', says: 'Do you trust this folder?' },
  { marker: 'do you trust the files', says: 'Do you trust this folder?' },
  { marker: 'do you trust the contents of this directory', says: 'Do you trust this folder?' },
  { marker: 'trust this folder? codex can', says: 'Do you trust this folder?' },
  { marker: 'opening will not change saved trust', says: 'Open this untrusted folder restricted?' },
  { marker: 'do you want to use this api key', says: 'Use the custom API key it detected?' },
  { marker: 'resume full session as-is', says: 'Resume from a summary, or the full session?' },
];

/**
 * Interrupt hints — the only literal strings both harnesses print while a turn runs.
 *
 * Deliberately NOT here: `background terminal running`. Codex prints that footer permanently while
 * IDLE whenever a background terminal exists, so treating it as busy makes such a session look like
 * it is working forever.
 */
const INTERRUPT_HINTS = ['esc to interrupt', 'ctrl+c to interrupt'];

/** Codex's `Working (6m52s • Esc to interrupt)`. The hint is clipped on a narrow pane, so the
 *  elapsed form has to stand on its own. */
const CODEX_ELAPSED = /\bworking\s*\(\s*\d+[ms]/;

/** Claude-family elapsed counters — `(12s · ⚒ 3.4k tokens`, `(5m 45s · ↓ 17.2k tokens`. Minutes and
 *  seconds may be space-separated, and the trailing separator dot is what stops a parenthesised
 *  number elsewhere on screen from matching. */
const CLAUDE_ELAPSED = /\(\s*(?:\d+\s*h\s*)?(?:\d+\s*m\s*)?\d+\s*s\s*[·•∙]/;

/** The same counter line seen by its token half, for frames whose elapsed clock has scrolled off. */
const TOKEN_COUNTER = /[\d.,]+k?\s*tokens\s*[·•∙]/;

/** Spinner glyph plus an animated verb ellipsis — `✻ Lollygagging…`, `✢ Fixing stall detection…`.
 *  The verb phrase can run to several words, so the bound is on length, not on word count.
 *
 *  Anchored to the START of a line: the spinner is drawn at the left edge, never inside a box. Claude
 *  2.1.281's feedback-draft panel titles itself `│ ✻ Bug report drafted: <title>… │` and stays on an
 *  IDLE screen; unanchored, its truncation ellipsis read as a spinner and held a finished session at
 *  "working" for hours. */
const SPINNER_PHRASE = /^[^\S\n]*[✻✳✶✽✢∗][^\n…]{1,120}…/mu;

/** How many rows, counted from the last non-blank one, Claude's compaction status line may sit above: the status area
 *  over the composer. The grammar of the line itself is `@ferretry/std/compaction-line`, the one every reader shares. */
const COMPACTING_WINDOW_LINES = 12;

/**
 * Whether the rows just above the composer show Claude's `Compacting conversation…` line, on any spinner tick, with or
 * without a counter (&B188). Before the first token counter is drawn the line carries no clock, and an idle compaction
 * starts on `·` or ASCII `*` ticks the general spinner phrase deliberately does not take (a bullet in prose would read
 * busy), so the compaction line is read on its own. A line further up is history.
 */
export function paneShowsCompacting(pane: string): boolean {
  const lines = pane.replaceAll('\r\n', '\n').trimEnd().split('\n').slice(-COMPACTING_WINDOW_LINES);
  return COMPACTING_LINE.test(lines.join('\n'));
}

/** `⏺` also prefixes tool-RESULT lines whose truncation ellipsis must not read as busy, so it keeps
 *  the strict single-word form only the spinner produces — at the left edge, like the phrase. */
const SPINNER_MARK = /^[^\S\n]*⏺\s*\S+…/mu;

/** Codex's post-interrupt banner. The turn is stopped and the composer is editable, so this screen
 *  is READY — and another interrupt keystroke sent into it would quit the TUI entirely. */
const INTERRUPTED_BANNER = 'tell the model what to do differently';

const PROMPT = /^\s*[│|]?\s*[>›❯»](?:[\s ].*)?$/u;

export function parsePaneMetadata(value: string): PaneMetadata {
  const [dead, exitCode, cursorX, cursorY, height, width] = value.trimEnd().split('|');
  const number = (field: string | undefined): number | undefined => {
    const parsed = Number(field);
    return field === undefined || field === '' || !Number.isFinite(parsed) ? undefined : parsed;
  };
  return {
    dead: dead === '1',
    exitCode: number(exitCode),
    cursorX: number(cursorX),
    cursorY: number(cursorY),
    height: number(height),
    width: number(width),
  };
}

/**
 * Active-turn evidence in the VISIBLE pane: interrupt hints, elapsed clocks, token counters and
 * spinner phrases.
 *
 * Ground truth for "the harness is working". A pane showing this must never be treated as idle,
 * finished, or failed — every caller that is about to send a key asks this first.
 */
export function paneShowsActiveWork(pane: string): boolean {
  return paneActiveWork(pane) !== undefined;
}

/**
 * HOW the visible pane shows active work, or `undefined` when it does not.
 *
 * `status` is the harness's live status line — an interrupt hint, an elapsed clock or a token counter,
 * which both harnesses print for as long as a turn runs. `spinner` is a spinner-shaped line and nothing
 * else: a running turn shows it too, but so can something on an idle screen that merely looks like one,
 * so it is the one reading a transcript that says the turn ENDED may overrule.
 */
export function paneActiveWork(pane: string): 'status' | 'spinner' | undefined {
  if (paneShowsLiveStatus(pane)) return 'status';
  // Compacting is work: a transcript that says the turn ENDED (an idle compaction starts from one) must not overrule it.
  if (paneShowsCompacting(pane)) return 'status';
  return SPINNER_PHRASE.test(pane) || SPINNER_MARK.test(pane) ? 'spinner' : undefined;
}

/** Whether any of the live-status readings (an interrupt hint, an elapsed clock, a token counter) is in this text. */
function showsStatus(lower: string): boolean {
  return (
    INTERRUPT_HINTS.some(marker => lower.includes(marker)) ||
    CODEX_ELAPSED.test(lower) ||
    CLAUDE_ELAPSED.test(lower) ||
    TOKEN_COUNTER.test(lower)
  );
}

/**
 * A harness's own status line above its composer: a spinner or bullet glyph at the left, then the reading inside the
 * line's parenthetical — Claude's `✻ Crunching… (12s · ↓ 1.4k tokens · esc to interrupt)`, Codex's
 * `• Working (5s • esc to interrupt)` and its `• Messages to be submitted … (press esc to interrupt …)`. The
 * parenthetical may be clipped open on a narrow pane. With reduced motion Claude 2.1.317 draws its spinner as a still
 * `●` (U+25CF), so that glyph is one too. Group 1 is the parenthetical onward; `working` is read on the
 * whole line, because Codex's clock is `Working (5s` and its word sits before the bracket.
 */
const STATUS_SHAPED = /^[^\S\n]*[✻✳✶✽✢∗·*•◦⏺●]\s[^(\n]*(\([^\n]*)$/u;

/**
 * Codex's status header with its animation off (`tui.animations = false`, or progress effects disabled): the same
 * `Working (2s • esc to interrupt)` with NO bullet, drawn from the first column (Codex 0.163
 * `status_indicator_widget.rs`). Its own prose is a `•` bullet or an indented continuation, never this.
 */
const CODEX_BARE_STATUS = /^Working\s*\(/u;

/**
 * Whether the visible pane shows a turn's live status: anywhere in the {@link liveRegion}, and above it only on a
 * {@link STATUS_SHAPED} line. The words alone are NOT evidence there: they are the agent's own prose as often as the
 * harness's — a transcript that quotes `esc to interrupt` held an idle ferret at "busy", and nothing was typed for it.
 */
function paneShowsLiveStatus(pane: string): boolean {
  const lines = pane.replaceAll('\r\n', '\n').split('\n');
  const start = liveRegionStart(lines);
  if (showsStatus(lines.slice(start).join('\n').toLowerCase())) return true;
  return lines.slice(0, start).some(line => {
    if (CODEX_BARE_STATUS.test(line)) return true;
    const shaped = STATUS_SHAPED.exec(line);
    if (shaped === null) return false;
    const lower = line.toLowerCase();
    return showsStatus((shaped[1] as string).toLowerCase()) || CODEX_ELAPSED.test(lower);
  });
}

/** A rule drawn flush left, the way Claude draws the rules above and below its composer. */
const FLUSH_RULE = /^[─━]{3,}/u;
/** The rule above Claude's composer when the session's name fills it from the left (` [2 messages, oldest first … ─`): it still ends as a rule. */
const NAMED_RULE = /[─━]\s*$/u;
/** Claude's prompt row: its glyph in the first column. */
const CLAUDE_PROMPT_ROW = /^[❯>](?:[\s ].*)?$/u;
/** Codex's prompt row: its glyph in the first column. */
const CODEX_PROMPT_ROW = /^›(?:[\s ].*)?$/u;
/** A row of a Claude draft below its prompt row: indented under the glyph. */
const DRAFT_CONTINUATION = /^\s{2,}\S/u;
/** How far up from the bottom of the frame a live composer may sit (as {@link idlePromptShown} reads it). */
const COMPOSER_WINDOW_LINES = 30;

/**
 * The first row of the frame's LIVE region — the harness's composer and everything drawn under it (its footer and
 * status rows) — or `0` when the frame shows no composer this can prove, so the whole frame is read as it always was.
 *
 * Proven means drawn the way only the harness draws it: Claude's `❯` row flush left directly under a flush rule (the
 * region opens at that rule), or Codex's `›` row flush left. A prompt-shaped row that is neither — a dialog's `❯ Yes`,
 * a boxed `│ > …` — proves nothing, and a screen that has no composer (a startup modal, a sign-in) is read whole.
 * Rows touching the composer from above, with no blank row between, belong to the region too.
 */
function liveRegionStart(lines: readonly string[]): number {
  const start = composerTop(lines);
  // Text TOUCHING the composer is part of what the harness drew with it — a modal's question sits on the row above its
  // own prompt-shaped row — so the region reaches up over it. The transcript is set off by a blank row.
  let top = start;
  while (top > 0 && (lines[top - 1] as string).trim() !== '') top -= 1;
  return top;
}

/** Where a proven composer begins (its opening rule, or Codex's prompt row), or `0` when there is none. */
function composerTop(lines: readonly string[]): number {
  let bottom = lines.length - 1;
  while (bottom > 0 && (lines[bottom] as string).trim() === '') bottom -= 1;
  const floor = Math.max(0, bottom - COMPOSER_WINDOW_LINES + 1);
  for (let index = bottom; index >= floor; index -= 1) {
    const line = lines[index] as string;
    if (!PROMPT.test(line) || isMenuRow(lines, index)) continue;
    if (CODEX_PROMPT_ROW.test(line)) return index;
    // A Claude draft's later rows are drawn indented under the glyph; its prompt row is the flush one above them.
    let row = index;
    while (row > 0 && !CLAUDE_PROMPT_ROW.test(lines[row] as string)) {
      const above = lines[row] as string;
      if (above.trim() !== '' && !DRAFT_CONTINUATION.test(above)) return 0;
      row -= 1;
    }
    if (row === 0 || !CLAUDE_PROMPT_ROW.test(lines[row] as string)) return 0;
    const above = lines[row - 1] as string;
    // A name may leave no rule at the row's start; then the plain rule under the box has to prove it.
    const ruled =
      FLUSH_RULE.test(above) ||
      (NAMED_RULE.test(above) && lines.slice(row + 1, bottom + 1).some(below => FLUSH_RULE.test(below)));
    return ruled ? row - 1 : 0;
  }
  return 0;
}

/**
 * The questions both harnesses ask before a tool runs — Claude's `Do you want to proceed?` /
 * `Do you want to make this edit to …`, Codex's `Would you like to run the following command?` /
 * `Allow command?`. Only ever read together with a numbered choice list, so prose that merely
 * contains one of these words never reads as a prompt.
 */
const PERMISSION_QUESTIONS = ['do you want to', 'would you like to', 'allow command', 'approve this'];

/** One numbered choice of a selector, cursor or not: `❯ 1. Yes`, `  2. No`, `› 1. Yes, proceed`. */
const NUMBERED_CHOICE = /^\s*[│|]?\s*(?:[>›❯»▌]\s*)?[1-9][.)]\s+\S/u;

/** How far up from the bottom of the frame a live permission prompt may sit. */
const PERMISSION_WINDOW_LINES = 25;

/**
 * A permission (or other choice) prompt the harness is blocked on, in the VISIBLE pane.
 *
 * The agent is not working and it is not the person's ordinary turn either: nothing moves until
 * somebody picks a choice. Recognition needs both halves — a permission question and at least two
 * numbered choices — within the bottom of the frame, because a choice list that has scrolled up is
 * history. So is one that stands above Claude's own message box: a ferret that asks "Would you like 1. … or 2. …?" is at
 * rest and waits for the answer, which used to wait for the list to leave the screen.
 */
export function paneShowsPermissionPrompt(pane: string): boolean {
  // Trailing blank rows first: a tall pane draws its prompt near the top and pads the rest, and those
  // rows would otherwise push the live prompt out of the window.
  // What stands in the message box is the person's, whatever it lists.
  const frame = pane.replaceAll('\r\n', '\n').trimEnd().split('\n');
  if (boxStandsLast(frame)) return false;
  const lines = withEmptyBox(frame).slice(-PERMISSION_WINDOW_LINES);
  const choices = lines.filter(line => NUMBERED_CHOICE.test(line)).length;
  if (choices < 2) return false;
  const lower = lines.join('\n').toLowerCase();
  return PERMISSION_QUESTIONS.some(question => lower.includes(question));
}

/** What a person is shown for the first-run theme picker. */
const THEME_PICKER_SAYS = 'Choose a text style (first-run setup)';

/**
 * The harness dialog the VISIBLE pane is parked on, as the words a person is shown for it, or
 * `undefined` when it shows none this module knows.
 *
 * Read from the bottom of the frame only, like {@link paneShowsPermissionPrompt}: a dialog that has
 * scrolled up was answered.
 */
export function paneBlockingPrompt(pane: string): string | undefined {
  const bottom = pane.replaceAll('\r\n', '\n').trimEnd().split('\n').slice(-PERMISSION_WINDOW_LINES).join('\n');
  const lower = bottom.toLowerCase();
  const marked = BLOCKING_PROMPTS.find(({ marker }) => lower.includes(marker))?.says;
  // The theme picker by its structure, the same reading the startup action presses Enter on: its heading quoted in the
  // transcript above an idle composer is not a dialog to wait on.
  return marked ?? (themePickerShown(bottom) ? THEME_PICKER_SAYS : undefined);
}

/**
 * Claude's question page footer (`Enter to select · Tab/Arrow keys to navigate · Esc to cancel`), and the other ways
 * Claude 2.1.327 draws it (4.x PR 3446): led by vim's `-- INSERT -- ·` (the middot is drawn, and optional here), or lengthened by `ctrl+g to edit in <Editor>`
 * with no `Esc to cancel` left. Matched with every space taken out, against the footer READ ACROSS ITS PHYSICAL ROWS
 * ({@link claudeFooterEndsFrame}), so a narrow pane that wraps it anywhere — between words, or mid-word as a terminal
 * does — still reads as one footer. Each is matched whole, to its last character: nothing else may follow the hint.
 */
const CLAUDE_FORM_FOOTERS = [
  /^(?:--insert--·?)?entertoselect·.+·esctocancel$/u,
  /^(?:--insert--·?)?entertoselect·(?:(?:↑\/↓(?:\(ortab\/arrowkeys\))?|tab\/arrowkeys)tonavigate(?:·ctrl\+gtoeditin[^·]+)?)?$/u,
];

/**
 * The most footer text, spaces out, read upward before giving up. The longest footer Claude draws (`-- INSERT --`, the
 * navigation hint and `ctrl+g to edit in <Editor>`) is about 90 characters, which at the narrowest pane the terminal
 * allows (`TERMINAL_MIN_COLUMNS`, 20) is five rows; this bound covers every width with room for a long editor name.
 */
const CLAUDE_FOOTER_MAX_CHARS = 160;

/**
 * Whether the frame ENDS with a Claude form footer: read from the last drawn row upward, joining as many physical rows as
 * the footer needs (no blank row between), until the joined text starts with the footer. Ending the frame is the
 * structure: an open form is the last thing Claude draws (every recorded form has no drawn row after its footer), while
 * the same words quoted in a transcript or typed into a composer always have the composer — and Codex its status row —
 * drawn below them.
 */
function claudeFooterEndsFrame(lines: readonly string[]): boolean {
  let row = lines.length - 1;
  while (row >= 0 && lines[row] === '') row -= 1;
  let joined = '';
  for (; row >= 0 && lines[row] !== ''; row -= 1) {
    // A rule is a composer's (or the form's own top edge), never a row of the footer.
    if (RULE_ROW.test(lines[row] as string)) return false;
    joined = (lines[row] as string).replace(/\s+/gu, '') + joined;
    if (joined.length > CLAUDE_FOOTER_MAX_CHARS) return false;
    if (CLAUDE_FORM_FOOTERS.some(footer => footer.test(joined))) return true;
  }
  return false;
}

/**
 * Claude's review page: the heading (2.1.327 draws `Review your answers`; 2.1.281 `Ready to submit your answers?`), the
 * selected answers, then `❯ 1. Submit answers` and `2. Cancel`. The same heading Conversation's review binder reads.
 */
const CLAUDE_REVIEW_HEADING = /^(?:review your answers|ready to submit your answers\?)$/u;
const SUBMIT_CHOICE = /^(?:❯\s*)?1\.\s*submit answers$/u;
const CANCEL_CHOICE = /^(?:❯\s*)?2\.\s*cancel$/u;

/**
 * The most rows a pane can be and still clip the review page's heading off while its `Submit answers` choice is the last
 * row shown: the heading sits seven rows above that choice, so a pane under eight rows (`TERMINAL_MIN_ROWS` is five)
 * never shows it.
 */
const CLAUDE_REVIEW_CLIPPED_MAX_ROWS = 7;

/**
 * Whether the frame ENDS with Claude's review page: the `Submit answers` choice is the last drawn row (a short pane
 * clips `Cancel` off below it) or is followed only by `2. Cancel`, and the page's heading sits above it with no
 * composer rule between (the page's own rule is above its heading). A pane too short to show the heading at all
 * ({@link CLAUDE_REVIEW_CLIPPED_MAX_ROWS}) is read by the choice alone, with no rule anywhere in it. Text quoted in a
 * transcript or typed into a composer always has the composer's rule and status row drawn below it.
 */
function claudeReviewEndsFrame(rows: readonly string[], frameRows: number): boolean {
  const submit = rows.findLastIndex(row => SUBMIT_CHOICE.test(row));
  if (submit < 0) return false;
  const below = rows.slice(submit + 1);
  if (below.length > 1 || (below.length === 1 && !CANCEL_CHOICE.test(below[0] as string))) return false;
  for (let row = submit - 1; row >= 0; row -= 1) {
    if (RULE_ROW.test(rows[row] as string)) return false;
    if (CLAUDE_REVIEW_HEADING.test(rows[row] as string)) return true;
  }
  return below.length === 0 && frameRows <= CLAUDE_REVIEW_CLIPPED_MAX_ROWS;
}

/**
 * Codex's form footer (`tab to add notes | enter to submit answer | esc to interrupt`): the bottom row, or followed only
 * by its own wrapped tail (`esc to interrupt` on 0.156.1's multi-question pages).
 */
const CODEX_FORM_FOOTER = /^(?:.+\|\s*)?enter to submit (?:answer|all)(?:\s*\|.+)?$/u;
const CODEX_FOOTER_TAIL = /^(?:.+\|\s*)?(?:esc to interrupt|←\/→ to navigate questions)$/u;

/** A composer's horizontal rule. Claude draws one under its composer, so text inside a composer always has one below. */
const RULE_ROW = /^[─━]{3,}/u;

/** How many drawn rows from the bottom a Codex question form's footer may sit in (its wrapped tail follows it). */
const QUESTION_FORM_WINDOW_LINES = 4;

/** What a person is shown for an open structured-question form. */
export const QUESTION_FORM_SAYS = 'A structured question is open';

/**
 * The structured-question form (Claude's AskUserQuestion, Codex's request_user_input) the VISIBLE pane is parked on,
 * as the words a person is shown for it, or `undefined`.
 *
 * Its own reader, not a {@link paneBlockingPrompt} marker: the turn look reads that one as a harness dialog, while a
 * form is the question service's to show. It exists for the send paths, which must never press a key at a form. With a
 * form open Claude draws a message waiting in its queue as `❯ text` directly above the form's rule — the shape of a
 * composer holding a draft — and a nudge that read it as its own unsent message pressed Enter into the form and
 * answered it for the owner (4.x, 2026-12-15).
 *
 * It reads the form's STRUCTURE, never its words alone: Claude's footer only where it ends the frame, its review page
 * only as the `Review your answers` heading with the `Submit answers` / `Cancel` choices ending the frame, and Codex's
 * footer only at the bottom. So `Review your answers` typed into a composer stays an ordinary draft, and a footer quoted
 * above a composer is conversation.
 *
 * `harness` is the REGISTERED key of the harness whose pane this is, where the caller knows it: each harness's form is
 * then read on its own panes only, so Claude's footer words in a Codex draft or transcript never hold that pane. Absent
 * (or a key the family table has no row for), both shapes are read, by structure alone.
 */
export function paneShowsQuestionForm(pane: string, harness?: string): string | undefined {
  const family = harness === undefined ? undefined : recordedFamilyOfKey(harness);
  const lines = pane
    .replaceAll('\r\n', '\n')
    .split('\n')
    .map(line => line.trim().toLowerCase());
  const rows = lines.filter(line => line !== '');
  const frameRows = lines.findLastIndex(line => line !== '') + 1;
  if (family !== 'codex' && (claudeFooterEndsFrame(lines) || claudeReviewEndsFrame(rows, frameRows)))
    return QUESTION_FORM_SAYS;
  const first = Math.max(0, rows.length - QUESTION_FORM_WINDOW_LINES);
  for (let index = first; index < rows.length; index++) {
    const row = rows[index] as string;
    const below = rows.slice(index + 1);
    if (below.some(line => RULE_ROW.test(line))) continue;
    if (family !== 'claude' && CODEX_FORM_FOOTER.test(row) && below.every(line => CODEX_FOOTER_TAIL.test(line)))
      return QUESTION_FORM_SAYS;
  }
  return undefined;
}

/**
 * Codex's `Waiting for startup  · esc cancel`: a submission it has accepted and PARKED.
 *
 * From Codex 0.166 the composer is drawn before startup has finished — startup waits on an
 * `account/read` round trip to chatgpt.com that can run to a fifteen-second timeout — and a payload
 * submitted in that window stays drawn in the composer with this line beneath it until startup ends,
 * when Codex sends it. Escape cancels the park and leaves the same text as an ordinary draft, which is
 * why the line, not the composer, is the proof that the submission was taken. Measured on 0.166.0
 * (`tests/fixtures/composer/codex-0.166.0-startup-*`).
 *
 * Only the LAST drawn line counts: the line sits directly under the composer, at the bottom of the
 * pane, and the same words anywhere above it are conversation — a transcript about this very screen,
 * for instance — not the harness speaking.
 */
const CODEX_STARTUP_WAIT = /^\s*waiting for startup\s+[·•]\s+esc cancel\s*$/u;

/** Whether Codex is holding a submission until its own startup finishes. */
export function paneShowsStartupWait(pane: string): boolean {
  const lines = pane.replaceAll('\r\n', '\n').trimEnd().split('\n');
  return CODEX_STARTUP_WAIT.test((lines.at(-1) ?? '').toLowerCase());
}

/**
 * The rows a start-up modal's words are read from: the live region, for above a proven composer the same words are the conversation (an
 * agent writing "sign in" or "log in" held its idle pane "not ready" for hours in v4). Beside Claude's box, a rule above it and one
 * below, only what TOUCHES it from above: the rule carries the session's name, the box what was typed, the status line under it a folder or a title, all of them
 * somebody's own words.
 */
function startupRows(lines: readonly string[]): string {
  const top = composerTop(lines);
  // Row 0 is also what an unproven composer answers, and then the whole frame is read.
  const claude =
    top > 0 && CLAUDE_PROMPT_ROW.test(lines[top + 1] ?? '') && lines.slice(top + 2).some(row => FLUSH_RULE.test(row));
  return lines.slice(liveRegionStart(lines), claude ? top : undefined).join('\n');
}

/** Whether the pane is working, parked, or on a modal: it shows no idle composer however it is drawn. */
function paneIsBusyOrBlocked(pane: string): boolean {
  const startup = startupRows(pane.replaceAll('\r\n', '\n').split('\n')).toLowerCase();
  if (STARTUP_BLOCKERS.some(marker => startup.includes(marker)) || paneShowsActiveWork(pane)) return true;
  // A parked submission is drawn in the composer, and the composer is not idle until Codex sends it.
  if (paneShowsStartupWait(pane)) return true;
  // A permission prompt's cursor row reads as a prompt line, and a message typed into it picks a row.
  if (parsePermissionPrompt(pane) !== undefined) return true;
  // So does a harness dialog's: Codex's `› 1. Review hooks` is shaped like a composer line.
  return parseHarnessDialog(pane) !== undefined;
}

/**
 * Whether the pane shows an IDLE composer — no working line, dialog or permission prompt — whatever the
 * box holds. Unlike {@link promptIsReady} it does not ask whether a send would be accepted: a composer
 * holding an unsent draft is idle, though its cursor is on the draft and not at the prompt's first
 * column. The turn look reads this, so a quiet pane with a draft in it settles `your-turn` (B187).
 */
export function idlePromptShown(pane: string): boolean {
  if (paneIsBusyOrBlocked(pane)) return false;
  if (pane.toLowerCase().includes(INTERRUPTED_BANNER)) return true;
  const lines = pane.split('\n');
  return lines.some((line, at) => at >= lines.length - 30 && PROMPT.test(line) && !isMenuRow(lines, at));
}

export function promptIsReady(pane: string, cursorY?: number, cursorX?: number): boolean {
  if (paneIsBusyOrBlocked(pane)) return false;
  if (pane.toLowerCase().includes(INTERRUPTED_BANNER)) return true;
  const lines = pane.split('\n');
  if (cursorY !== undefined && cursorY >= 0 && cursorY < lines.length) {
    const line = lines[cursorY]!;
    return (cursorX === undefined || cursorX <= 2) && PROMPT.test(line) && !isMenuRow(lines, cursorY);
  }
  return lines.slice(-30).some(line => PROMPT.test(line));
}

/** Parse {@link paneActivityFormat}: the metadata fields, then the activity stamp, scrollback size and identity. */
export function parsePaneActivity(value: string): PaneActivity {
  const fields = value.trimEnd().split('|');
  const metadata = parsePaneMetadata(fields.slice(0, 6).join('|'));
  const whole = (field: string | undefined): number | undefined =>
    field !== undefined && /^\d+$/u.test(field) ? Number(field) : undefined;
  const identity = parsePaneIdentity(`${fields[8] ?? ''} ${fields[9] ?? ''}`);
  return {
    ...metadata,
    ...(whole(fields[6]) === undefined ? {} : { activityAt: whole(fields[6]) }),
    ...(whole(fields[7]) === undefined ? {} : { historySize: whole(fields[7]) }),
    ...(identity === undefined ? {} : { paneId: identity.paneId, pid: identity.pid }),
  };
}

/** A live pane's state, as `TmuxController.state` reports it, from its metadata and its captured frames. */
export function paneStateFrom(metadata: PaneMetadata, visible: string, history = ''): PaneState {
  return {
    alive: true,
    ...metadata,
    promptReady: !metadata.dead && promptIsReady(visible, metadata.cursorY, metadata.cursorX),
    history,
    visible,
  };
}

/** A frame captured earlier, with the activity it was captured under and the second the capture began. */
export interface CapturedFrame {
  readonly activity: PaneActivity;
  readonly visible: string;
  /** The UNIX second, by the same clock tmux stamps activity with, at which the capture was asked for. */
  readonly capturedAtSecond: number;
}

/**
 * Whether a frame captured earlier is certainly still the frame on screen — so it need not be captured
 * again.
 *
 * Only when nothing that moves with a redraw has moved — cursor, size, scrollback, death — AND the
 * window's last output came in a second that ENDED before the capture began. tmux stamps activity in
 * whole seconds, so output later in the very second the frame was captured would leave the stamp
 * unchanged; demanding the capture start in a later second than the stamp is what makes that
 * impossible to miss. Anything unknown answers `false`, which costs one capture, never a stale screen.
 */
export function capturedFrameIsCurrent(frame: CapturedFrame | undefined, activity: PaneActivity): boolean {
  if (frame === undefined || activity.activityAt === undefined || activity.historySize === undefined) return false;
  const before = frame.activity;
  return (
    frame.capturedAtSecond > activity.activityAt &&
    before.activityAt === activity.activityAt &&
    before.historySize === activity.historySize &&
    before.dead === activity.dead &&
    before.cursorX === activity.cursorX &&
    before.cursorY === activity.cursorY &&
    before.height === activity.height &&
    before.width === activity.width &&
    before.paneId === activity.paneId
  );
}

/**
 * Resolve a session target the way tmux does for a plain name: the session of exactly that name, else
 * the ONE session the name is a prefix of. Our names hold no glob characters (`sessionTarget` admits
 * none), so tmux's pattern pass can never match anything the exact pass did not. `undefined` when tmux
 * would refuse: nothing matches, or the prefix is ambiguous.
 */
export function resolveSessionTarget(target: string, names: Iterable<string>): string | undefined {
  const candidates: string[] = [];
  for (const name of names) {
    if (name === target) return name;
    if (name.startsWith(target)) candidates.push(name);
  }
  return candidates.length === 1 ? candidates[0] : undefined;
}

/**
 * Parse {@link paneIdentityTableFormat}: each session's active pane, keyed by session name. A row that is
 * not its window's active pane in its session's active window is not the pane `-t <session>` names.
 */
export function parsePaneIdentityTable(output: string): ReadonlyMap<string, PaneIdentity> {
  const table = new Map<string, PaneIdentity>();
  for (const row of output.split('\n')) {
    const [session = '', active = '', paneId = '', pid = ''] = row.split('\t');
    const identity = active === '11' ? parsePaneIdentity(`${paneId} ${pid}`) : undefined;
    if (session !== '' && identity !== undefined) table.set(session, identity);
  }
  return table;
}

/** Parse the listing of {@link drewAtArguments}. `undefined` when no row holds a time: this tmux keeps none. */
export function parseDrewAt(output: string): ReadonlyMap<string, number> | undefined {
  const times = new Map<string, number>();
  for (const row of output.split('\n')) {
    const [, pane, second] = /^(%\d+) (\d+)$/u.exec(row.trim()) ?? [];
    if (pane !== undefined && second !== undefined) times.set(pane, Number(second));
  }
  return times.size === 0 ? undefined : times;
}

/** A pane's tmux id and the pid of the process it runs. */
export interface PaneIdentity {
  readonly paneId: string;
  readonly pid: number;
}

/**
 * Parse `#{pane_id} #{pane_pid}`, whatever the locale tmux printed it under.
 *
 * Neither field can hold a space, a tab or an underscore, so any one of the three separates them.
 * That matters because the separator is the one character tmux may rewrite: a tmux client with no
 * UTF-8 locale prints a tab as `_`, and a parser that split on the tab alone read `%0_2475105` as a
 * pane with no pid — which failed every session a daemon without a locale ever launched.
 */
export function parsePaneIdentity(output: string): PaneIdentity | undefined {
  const match = /^(%(?:0|[1-9][0-9]*))[\t _]([1-9][0-9]*)$/u.exec(output.trim());
  if (match === null) return undefined;
  const pid = Number(match[2]);
  return Number.isSafeInteger(pid) && pid > 1 ? { paneId: match[1] as string, pid } : undefined;
}
