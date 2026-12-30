import type { PendingQuestion } from '@ferretry/core-mailbox/contract';
import { cellWidth } from '@ferretry/std';
import type { StructuredQuestionAnswer } from '../../seams/protocol.ts';

/**
 * Reading a harness's native question form off a captured pane.
 *
 * The answer driver types into whatever this file says is on screen, so it is pure and it refuses to
 * guess. Every shape below was captured from a real pane (fixtures `tests/fixtures/question-forms/`):
 *
 *   Claude Code 2.1.281   `❯ 1. Label` rows with the description indented beneath; a single question
 *                          is drawn with a `│` gutter on every wrapped line of its text; the free-form
 *                          row is `Type something.` and is its own text field; a multi-select row is
 *                          `[ ] Label`, Enter TOGGLES it, and a separate unnumbered `Submit` row ends
 *                          the page; a multi-select or multi-question form ends on a "Review your
 *                          answers" page whose `Submit answers` row must be chosen as well.
 *                          Such a form is TABBED: a strip `←  ☒ Colour  ☐ Extras  ✔ Submit  →` above
 *                          the question ticks each question once it has an answer, ←/→ move between
 *                          tabs, answering a tab moves to the next one, and a tab revisited after it
 *                          was answered marks its chosen row `Label ✔`. The review page lists every
 *                          answered question as `● question` then `→ answer`, and warns when any is
 *                          still unanswered.
 *   Codex 0.156.1          `› 1. Label  description` — two columns flattened onto one line; a
 *                          `Question 1/2` header; the free-form row is `None of the above` and takes
 *                          its text as a note opened with Tab.
 *
 * WHY THE SCROLLBACK IS READ AS WELL AS THE SCREEN. A form taller than the pane pushes its own header —
 * the question text — off the top of the screen, while its rows and cursor stay at the bottom. The rows
 * are bound ONLY on the visible screen, because a form that has closed leaves its rows in the scrollback
 * and a stale row must never be mistaken for a live one; the question text is searched for upward from
 * those rows, through the scrollback if it has to be, but never past the form's own top border.
 */

export type RenderedQuestion = PendingQuestion['questions'][number];

/**
 * How the harness takes free-form text, read off the row it rendered for it.
 *
 * `inline`: the row is itself a text field (Claude) — paste on it, then Enter.
 * `notes`: Tab opens a note under the row (Codex) — Tab, paste, then Enter.
 * `page`: Enter opens a separate free-form page that is bound again before the text is pasted.
 */
type FreeFormEntry = 'inline' | 'notes' | 'page';

/** The label a free-form answer is driven as, whatever the harness calls its row. */
const FREE_FORM_LABEL = 'Other';

export interface BoundQuestionForm {
  /** Every navigable row, in Up/Down order; the free-form row is named {@link FREE_FORM_LABEL}. */
  readonly labels: readonly string[];
  /** Whether each row's multi-select box is ticked; `false` for a row without one. */
  readonly checked: readonly boolean[];
  /** The navigation index the cursor is on, or `undefined` when no bound row carries it. */
  readonly cursor: number | undefined;
  readonly freeForm?: { readonly index: number; readonly entry: FreeFormEntry };
  /** The navigation index of a separate Submit row that ends a multi-select page. */
  readonly submit?: number;
  /** The row a revisited, already answered tab marks `✔` as its answer. */
  readonly chosen?: number;
  /** The row accepted as the typed answer the caller had evidence this tab holds ({@link bindQuestionForm}'s `held`). */
  readonly heldRow?: number;
}

export interface ReviewPage {
  /** The navigation index of the cursor, or `undefined` when it is not on a bound row. */
  readonly cursor: number | undefined;
  /** The navigation index of the row that submits the reviewed answers. */
  readonly submit: number;
  /** The answer the page lists for each pending question, in question order; `undefined` when unlisted. */
  readonly shown: readonly (string | undefined)[];
}

/** A tabbed form's strip, bound to the pending questions. */
export interface TabStrip {
  /** Whether each pending question's tab is ticked as answered, in question order. */
  readonly answered: readonly boolean[];
}

/** The pane as the binder reads it: scrollback above the screen, and where the screen begins. */
export interface QuestionScreen {
  readonly lines: readonly string[];
  readonly visibleFrom: number;
}

interface Row {
  readonly line: number;
  readonly cursor: boolean;
  readonly checked: boolean | undefined;
  /** Marked `✔` as a revisited tab's answer. */
  readonly chosen: boolean;
  readonly text: string;
  /** Everything the row draws after its number and box, whole: the Codex column split is NOT applied to it. */
  readonly full: string;
  /** Lines under the row that belong to it (a wrapped label, then its description). */
  readonly continuation: readonly string[];
}

interface Block {
  readonly rows: readonly Row[];
  readonly submit?: { readonly line: number; readonly cursor: boolean };
  /** The lines between the form's top border and its first row, searched upward until a rule or a strip: where a review is read. */
  readonly header: readonly string[];
  /**
   * The lines from the form's STRUCTURAL top down to its first row, or `undefined` when no top could be established
   * ({@link formTop}). Question identity is read from this and only this: a form whose top is unknown is not read.
   */
  readonly form: readonly string[] | undefined;
}

const CURSOR = '[❯›>➜▶]';
/** `❯ 1. Label`, `  2. Label`, `  › 1. Label  description`: at most four columns before the number. */
const NUMBERED_ROW = new RegExp(
  `^(?<lead> *)(?<cursor>${CURSOR} ?)?(?<pad> *)(?<number>\\d{1,2})\\.\\s+(?<rest>.*)$`,
  'u',
);
/** The unnumbered row that ends a page of several answers: `Submit`, or `Next` while more questions follow (2.1.358). */
const SUBMIT_ROW = new RegExp(`^\\s*(?<cursor>${CURSOR})?\\s*(?:Submit|Next)\\s*$`, 'u');
const CHECKBOX = /^\[(?<mark>.)\]\s+/u;
/** A full-width horizontal rule: the border Claude draws above and inside a form. */
const RULE = /^\s*[─━═]{8,}\s*$/u;
/** Codex's header, `Question 1/2 (2 unanswered)`, which is where its form begins: the whole line and nothing after it. */
const CODEX_HEADER = /^\s*Question \d+\/\d+(?: \(\d+ unanswered\))?\s*$/u;
/** Where Codex draws that header in every recorded pane (0.156.1, 0.164.0): two columns in, never at the edge. */
const CODEX_FORM_HEADER = /^ {2}Question \d+\/\d+(?: \(\d+ unanswered\))?\s*$/u;
/** The gutter a harness draws beside a quoted question, which is not part of its text. */
const GUTTER = /^\s*[│┃▏▎▍]\s?/u;
/** How far above its rows a form's header may be searched for, scrollback included. */
const HEADER_REACH = 200;
/**
 * The signs of a form too tall for its pane, which scrolls INSIDE itself (2.1.358): an arrow `↑` or `↓` where the cursor sign
 * stands on the row at the edge, and the line `+1 more option`. The rows it hides are not in the scrollback either.
 */
const SCROLL_SIGN = /^\s*(?:[↑↓]\s+\d{1,2}\.|\+\d+ more options?\b)/u;
/** The key hints under a form, which end on what Esc does: `↑/↓ to navigate · enter to select · esc to cancel`. */
const FORM_HINTS = /\besc to cancel\s*$/iu;
/** The arrows around a strip. Whether the line IS Claude's strip is {@link stripTabs}: the arrows alone are also a question. */
const TAB_STRIP = /^\s*←\s+(?<tabs>.+?)\s+→\s*$/u;
const TAB = /^(?<mark>[☐☒])\s+(?<label>.+)$/u;
/**
 * Claude Code 2.1.358's strip: `Ask  Part 1 ✔   Part 2   Submit` — it begins with `Ask`, has no arrows and no box marks, and a
 * tab is ticked with `✔` after its name. Read as the older strip's tabs (`☒ Part 1`, `☐ Part 2`, `✔ Submit`), so everything
 * built on those reads both. A tab is ticked at its FIRST tick, so the mark says a tab holds something, not that it is done.
 */
const ASK_STRIP = /^\s*Ask\s{2,}(?<tabs>\S.*?)\s*$/u;
const ASK_TAB = /^(?<label>.+?)(?<done>\s+✔)?$/u;
/** 2.1.358's chip over a single question: `Ask · Part 1`, where the older form drew `☐ Header`. */
const ASK_CHIP = /^Ask · (?<label>.+)$/u;
const SUBMIT_TAB = /^✔\s+Submit$/u;
/** The mark a revisited tab puts after the row it was answered with. */
const CHOSEN = /\s+✔$/u;

const FREE_FORM_ROWS: readonly { readonly pattern: RegExp; readonly entry: FreeFormEntry }[] = [
  { pattern: /^type something(?: else)?\.?$/iu, entry: 'inline' },
  { pattern: /^none of the above$/iu, entry: 'notes' },
  { pattern: /^other(?:…|\.\.\.)?$/iu, entry: 'page' },
];

const compact = (value: string): string => value.replace(/\s+/gu, ' ').trim();
/** Whitespace-free, so a wrap at any column — even inside a word — compares equal to the source. */
const dense = (value: string): string => value.replace(/\s+/gu, '');

function lines(text: string): string[] {
  const split = text.split('\n');
  if (split.at(-1) === '') split.pop();
  return split;
}

/**
 * The scrollback above the screen, then the screen.
 *
 * `history` is a capture of the whole pane (`capture-pane -S -`), which ENDS with the visible screen; only
 * the part above it is new. Two captures are not one instant, so a history that does not end the way the
 * screen does contributes nothing rather than lines that might be out of order.
 */
export function questionScreen(visible: string, history: string): QuestionScreen {
  const screen = lines(visible);
  const all = lines(history);
  const above = all.length > screen.length ? all.slice(0, all.length - screen.length) : [];
  const tail = all.slice(above.length);
  const aligned = tail.length === screen.length && tail.every((line, index) => line === screen[index]);
  const scrollback = aligned ? above : [];
  return { lines: [...scrollback, ...screen], visibleFrom: scrollback.length };
}

function numbered(line: string): Omit<Row, 'continuation' | 'line'> & { readonly number: number } {
  // A revisited tab's `Label ✔` is read as the label plus the mark, so it binds like any other row.
  const match = NUMBERED_ROW.exec(line);
  const groups = match?.groups;
  const none = { number: 0, cursor: false, checked: undefined, chosen: false, text: '', full: '' };
  if (groups === undefined) return none;
  const lead = (groups.lead ?? '').length + (groups.cursor ?? '').length + (groups.pad ?? '').length;
  if (lead > 4) return none;
  const rest = groups.rest ?? '';
  const box = CHECKBOX.exec(rest);
  const label = box === null ? rest : rest.slice(box[0].length);
  // Codex flattens its two columns onto one line; only the first is the label. A typed answer is read from the whole row.
  const full = compact(label);
  const text = compact(label.split(/\s{2,}/u)[0] ?? '');
  return {
    number: Number(groups.number),
    cursor: groups.cursor !== undefined,
    checked: box === null ? undefined : (box.groups?.mark ?? ' ') !== ' ',
    chosen: CHOSEN.test(full),
    text: text.replace(CHOSEN, ''),
    full: full.replace(CHOSEN, ''),
  };
}

/**
 * The LAST run of rows numbered 1, 2, 3… whose rows all lie on the visible screen.
 *
 * A rule ends a run (Claude's `Chat about this` sits below one and is not an answer), and so does a
 * number out of sequence. The last run is the live form: whatever a transcript printed above it —
 * including a prompt that quoted the very same options — came earlier.
 */
function lastBlock(screen: QuestionScreen): Block | undefined {
  let found: Block | undefined;
  let rows: Row[] = [];
  let submit: Block['submit'];
  let open = false;
  let scrolled = false;
  const close = (): void => {
    // A form that scrolls inside itself shows some rows and hides the rest: it is not read, so nothing is typed into it.
    if (scrolled) found = undefined;
    else if (rows.length > 0 && (rows[0]?.line ?? -1) >= screen.visibleFrom)
      found = {
        rows,
        ...(submit === undefined ? {} : { submit }),
        header: headerAbove(screen, rows[0]?.line ?? 0),
        form: formTop(screen, rows[0]?.line ?? 0),
      };
    rows = [];
    submit = undefined;
    open = false;
    scrolled = false;
  };
  for (let index = 0; index < screen.lines.length; index++) {
    const line = screen.lines[index] ?? '';
    const row = numbered(line);
    if (row.number === 1) {
      close();
      open = true;
    }
    if (open && row.number === rows.length + 1 && submit === undefined) {
      rows.push({
        line: index,
        cursor: row.cursor,
        checked: row.checked,
        chosen: row.chosen,
        text: row.text,
        full: row.full,
        continuation: [],
      });
      continue;
    }
    if (!open) continue;
    // The footer under a form ends it: 2.1.358 draws no rule between the rows and their hints, so it is not a row's description.
    if (row.number > 0 || RULE.test(line) || FORM_HINTS.test(line)) {
      close();
      continue;
    }
    if (SCROLL_SIGN.test(line)) scrolled = true;
    const submitRow = SUBMIT_ROW.exec(line);
    if (submitRow !== null && submit === undefined) {
      submit = { line: index, cursor: submitRow.groups?.cursor !== undefined };
      continue;
    }
    const last = rows.at(-1);
    if (last !== undefined && submit === undefined && line.trim() !== '')
      rows[rows.length - 1] = { ...last, continuation: [...last.continuation, line] };
  }
  close();
  return found;
}

function askStripTabs(line: string): readonly string[] | undefined {
  const tabs = ASK_STRIP.exec(line)?.groups?.tabs?.split(/\s{2,}/u);
  if (tabs === undefined || tabs.length < 2 || tabs.at(-1) !== 'Submit') return undefined;
  const named = tabs.slice(0, -1).map(tab => ASK_TAB.exec(tab)?.groups);
  if (named.some(tab => tab?.label === undefined)) return undefined;
  return [...named.map(tab => `${tab?.done === undefined ? '☐' : '☒'} ${tab?.label}`), '✔ Submit'];
}

/** The name a chip over a question carries — `☐ Header` (2.1.281) or `Ask · Header` (2.1.358) — or `undefined` for any other line. */
function chipLabel(line: string): string | undefined {
  const text = line.trim();
  return TAB.exec(text)?.groups?.label ?? ASK_CHIP.exec(text)?.groups?.label;
}

/**
 * Whether the visible screen shows a question form that scrolls inside itself: its own footer, and an arrow in the place of the
 * cursor or a `+N more option` line. Such a form is refused, and this is how the refusal says why.
 */
export function formScrollsInside(screen: QuestionScreen): boolean {
  const visible = screen.lines.slice(screen.visibleFrom);
  const footer = visible.findLastIndex(line => FORM_HINTS.test(line));
  if (footer < 0) return false;
  // Only from the form's own top border down: a line of the chat above it may say anything, a form that fits is still a form.
  const top = visible.slice(0, footer).findLastIndex(line => RULE.test(line));
  return visible.slice(top + 1, footer).some(line => SCROLL_SIGN.test(line));
}

/**
 * Whether these words fit the form as it is drawn now: the program draws the whole of long words on their row and, when the form is
 * then taller than the window, keeps the END of it and scrolls the question and the first rows out of sight. Counted BEFORE anything
 * is typed: the form's own height (its top border down to its footer) plus the lines the words need at the width of that border
 * (a margin for the row's number, its box and the way words break) must leave a line of the window free. A screen that shows no
 * form with a footer cannot be judged here, so it fits.
 */
export function wordsFit(screen: QuestionScreen, text: string): boolean {
  const room = wordsRoom(screen);
  return room === undefined || cellWidth(text.replace(/\s+/gu, ' ').trim()) <= room;
}

/**
 * How many letters of words the form as drawn now has room for (the count behind {@link wordsFit}), or `undefined` when the screen
 * shows no form to count on. The words may take as many lines as leave one line of the window free below the form.
 */
export function wordsRoom(screen: QuestionScreen): number | undefined {
  const visible = screen.lines.slice(screen.visibleFrom);
  const footer = visible.findLastIndex(line => FORM_HINTS.test(line));
  if (footer < 0) return undefined;
  const top = visible.slice(0, footer).findLastIndex(line => RULE.test(line));
  if (top < 0) return undefined;
  const per = Math.max(20, (visible[top] ?? '').trim().length - 14);
  // The form's own lines already hold the row's one line, which always goes; a free line of the window is asked only for each
  // FURTHER line of the words, so a form that fills the window exactly still takes one line.
  const lines = visible.length - 1 - (footer - top + 1) + 1;
  return Math.max(1, lines) * per;
}

/**
 * Claude's tab strip, positively read: the arrows around ticked-or-not tabs that END on `✔ Submit`. The tabs, or
 * `undefined` for any other line — a question that merely sits between arrows is its text, not a strip.
 */
function stripTabs(line: string): readonly string[] | undefined {
  if (GUTTER.test(line)) return undefined;
  const asked = askStripTabs(line);
  if (asked !== undefined) return asked;
  const tabs = TAB_STRIP.exec(line)
    ?.groups?.tabs?.trim()
    .split(/\s{2,}/u);
  if (tabs === undefined || tabs.length < 2 || !SUBMIT_TAB.test(tabs.at(-1) ?? '')) return undefined;
  return tabs.slice(0, -1).every(tab => TAB.test(tab)) ? tabs : undefined;
}

/**
 * The lines between a form's first row and its top: a rule, Codex's `Question n/m`, or Claude's tab
 * strip. The strip is a top of its own because the rule above it is not always kept: once a re-drawn
 * form has scrolled, the line above the strip can be anything the transcript printed — including a
 * prompt that quotes another of the form's questions. Only the harness's exact forms end the search: a question
 * whose own text begins like a header does not.
 */
function headerAbove(screen: QuestionScreen, first: number): readonly string[] {
  const header: string[] = [];
  for (let index = first - 1; index >= Math.max(0, first - HEADER_REACH); index--) {
    const line = screen.lines[index] ?? '';
    if (RULE.test(line)) break;
    header.unshift(line);
    if (CODEX_HEADER.test(line) || stripTabs(line) !== undefined) break;
  }
  return header;
}

/**
 * Where the live form BEGINS, from the structure the harness draws — never from a line that merely looks like a header.
 *
 * Walking up from the first row, the form begins at:
 *   - Claude's horizontal rule, the border it draws above the form (a rule that was not kept leaves a blank line, so
 *     the strip below it is a top of its own); or
 *   - the harness's exact opening form — Claude's tab strip, Codex's `  Question n/m` — that stands directly under a
 *     blank line (or the rule), which is how every recorded pane draws it. A decoration-shaped line that sits directly
 *     under some other text is not a top: it is a line of that text, and the text above it is part of what must be consumed.
 *
 * A run of such openings (a strip, a blank, a Codex header) is ONE top, so the first is not dropped. Where no top can be
 * established within {@link HEADER_REACH} lines the answer is `undefined`, and a form with no known top is never read.
 */
function formTop(screen: QuestionScreen, first: number): readonly string[] | undefined {
  const blank = (index: number): boolean => (screen.lines[index] ?? '').trim() === '';
  const opening = (line: string): boolean =>
    !GUTTER.test(line) && (CODEX_FORM_HEADER.test(line) || stripTabs(line) !== undefined);
  let top: number | undefined;
  for (let index = first - 1; index >= Math.max(0, first - HEADER_REACH); index--) {
    const line = screen.lines[index] ?? '';
    if (RULE.test(line)) return screen.lines.slice(index + 1, first);
    if (blank(index)) continue;
    if (opening(line)) {
      // Anchored: the line above is blank. (Index 0 has nothing above it in the capture: unknown, so not a top.)
      top = index > 0 && blank(index - 1) ? index : undefined;
      continue;
    }
    if (top !== undefined) return screen.lines.slice(top, first);
  }
  return undefined;
}

/**
 * Whether the form IS exactly this question, read by position: from the form's structural top down to the question, every
 * line is consumed in order by [the tab strip that names the stored header] [Codex's `Question n/m`] [the own chip, equal
 * to the stored header], and what is left is the question's text, compared literally and completely.
 *
 * A line is decoration because of WHERE it is and THAT it has the harness's exact form — never because its text looks
 * like decoration, so a question that begins `☐`, `Question 1/2:` or sits between arrows is still its own text. A line that
 * nothing consumes — a foreign heading, a second or misplaced chip, a longer body — leaves the form unread. A question
 * that stored no header has nothing to compare a strip or a chip with, so NO chip is ever set aside for it: the header is
 * part of the tool payload, and a heading it cannot name is some other heading. A header that merely contains the text — a
 * permission prompt quoting it, a dialog that adds to it — is some other surface.
 */
function headerIs(form: readonly string[] | undefined, question: RenderedQuestion): boolean {
  const wanted = dense(question.question);
  if (form === undefined || wanted === '') return false;
  const lines = form.filter(line => line.trim() !== '');
  const named = question.header;
  const isStrip = (line: string): boolean => {
    const tabs = stripTabs(line);
    return (
      named !== undefined &&
      tabs !== undefined &&
      tabs.slice(0, -1).some(tab => tabNames(TAB.exec(tab)?.groups?.label ?? '', named))
    );
  };
  const isCodex = (line: string): boolean => !GUTTER.test(line) && CODEX_HEADER.test(line);
  const isChip = (line: string): boolean => {
    const chip = GUTTER.test(line) ? undefined : chipLabel(line);
    return chip !== undefined && named !== undefined && tabNames(chip, named);
  };
  const decorations: readonly ((line: string) => boolean)[] = [isStrip, isCodex, isChip];
  const body = (from: number): boolean =>
    dense(
      lines
        .slice(from)
        .map(line => line.replace(GUTTER, ''))
        .join('\n'),
    ) === wanted;
  const walk = (from: number, stage: number): boolean =>
    body(from) ||
    decorations.slice(stage).some((is, offset) => {
      const line = lines[from];
      return line !== undefined && is(line) && walk(from + 1, stage + offset + 1);
    });
  return walk(0, 0);
}

function shows(header: readonly string[], text: string): boolean {
  const wanted = dense(text);
  return wanted !== '' && dense(header.map(line => line.replace(GUTTER, '')).join('\n')).includes(wanted);
}

/** Whether a row is this label: its first line, or its first line joined to a wrapped remainder. */
function rowIs(row: Row, label: string): boolean {
  const wanted = dense(label);
  let text = dense(row.text);
  if (text === wanted) return true;
  for (const line of row.continuation.slice(0, 2)) {
    text += dense(line);
    if (text === wanted) return true;
    if (!wanted.startsWith(text)) return false;
  }
  return false;
}

/**
 * The exact pending question, positively bound on the pane — or `undefined`.
 *
 * Bound means the live form IS the stored question, nothing more and nothing less: its header is exactly the question's
 * text, and its rows are exactly the stored options, in order and in number, plus at most one more — the free-form row
 * (recognised by name and offered as {@link FREE_FORM_LABEL}) or, on a revisited tab, the typed answer that took its place
 * (marked `✔`). A header that only contains the question, or a menu that only contains the options among rows of its
 * own, is a different prompt, whatever it shares with this one.
 */
export function bindQuestionForm(
  screen: QuestionScreen,
  question: RenderedQuestion,
  /** The inline free-form row text was pasted into: it draws the typed text, so it is neither an option nor the placeholder. */
  typedRow?: number,
  /**
   * The typed answers this drive has evidence the tab holds (it asked for exactly that text, or the review page listed
   * it): the one row, marked `✔`, that may stand in place of the free-form row. Without any, a row the stored question never
   * listed is a foreign row, however it is marked.
   */
  held: readonly string[] = [],
): BoundQuestionForm | undefined {
  const block = lastBlock(screen);
  if (block === undefined || !headerIs(block.form, question)) return undefined;
  const options = question.options?.map(option => compact(option.label)) ?? [];
  if (options.length === 0) return undefined;
  const labels: string[] = [];
  let freeForm: BoundQuestionForm['freeForm'];
  for (const [index, row] of block.rows.entries()) {
    if (index === typedRow) {
      labels.push(row.full);
      continue;
    }
    const option = options.find(label => label !== FREE_FORM_LABEL && rowIs(row, label));
    const entry = FREE_FORM_ROWS.find(candidate => candidate.pattern.test(row.text))?.entry;
    if (option !== undefined) labels.push(option);
    else if (entry !== undefined && freeForm === undefined) {
      labels.push(FREE_FORM_LABEL);
      freeForm = { index, entry };
    } else labels.push(row.full);
  }
  // The one row that is not an option: the free-form row, the row text was pasted into, or the typed answer a revisited tab
  // holds — and that last only when the caller named the very text it holds.
  const heldAt =
    held.length === 0
      ? -1
      : block.rows.findIndex(
          (row, index) =>
            row.chosen &&
            labels[index] === row.full &&
            !options.includes(row.full) &&
            held.some(text => holdsText(rowWords(row), text)),
        );
  const heldRow = typedRow === undefined && freeForm === undefined && heldAt >= 0 ? heldAt : undefined;
  const extra = typedRow ?? freeForm?.index ?? heldRow;
  const stored = extra === undefined ? options : options.filter(label => label !== FREE_FORM_LABEL);
  const drawn = extra === undefined ? labels : labels.filter((_, index) => index !== extra);
  if (drawn.length !== stored.length || !drawn.every((label, index) => label === stored[index])) return undefined;
  const submit = block.submit === undefined ? undefined : block.rows.length;
  const onRow = block.rows.findIndex(row => row.cursor);
  const chosen = block.rows.findIndex(row => row.chosen);
  return {
    labels,
    checked: block.rows.map(row => row.checked === true),
    cursor: onRow >= 0 ? onRow : block.submit?.cursor === true ? submit : undefined,
    ...(freeForm === undefined ? {} : { freeForm }),
    ...(submit === undefined ? {} : { submit }),
    ...(chosen < 0 ? {} : { chosen }),
    ...(heldRow === undefined ? {} : { heldRow }),
  };
}

/**
 * What a row draws as words: its first line and every line the words went on in (a long answer breaks over lines, deeper
 * under a box), as one text. The `✔` a tab gone back to puts at the end of the FIRST line is already taken off it.
 */
const rowWords = (row: Row): string => compact([row.full, ...row.continuation].join(' '));

/** Whether a row draws exactly this text, ALL of it: a row cut with an ellipsis is not words we typed, however they begin. */
function drawsWhole(drawn: string | undefined, text: string): boolean {
  const shown = dense((drawn ?? '').replace(CHOSEN, ''));
  return shown !== '' && shown === dense(text);
}

/**
 * Whether the row the words were pasted into draws words that are not ours: not the whole of them, and not a long answer the pane
 * cut short with an ellipsis. (The caller has ruled out the placeholder and a beginning of ours.)
 */
export function rowShowsOtherWords(screen: QuestionScreen, typed: TypedRow): boolean {
  const row = lastBlock(screen)?.rows[typed.index];
  if (row === undefined) return false;
  const words = rowWords(row).replace(CHOSEN, '');
  const shown = dense(words);
  if (shown === '' || drawsWhole(words, typed.text)) return false;
  return !(shown.endsWith('…') && dense(typed.text).startsWith(shown.slice(0, -1)));
}

/**
 * Whether OTHER words stand on the free-form row of this question's form: the form is the stored question with its free-form row
 * drawing words, and those are not a placeholder. They are somebody's (an earlier try's, a person's at the terminal), and
 * nothing may be typed behind them or over them.
 */
export function otherWordsStanding(screen: QuestionScreen, question: RenderedQuestion): boolean {
  const index = (question.options ?? []).filter(option => compact(option.label) !== FREE_FORM_LABEL).length;
  const row = lastBlock(screen)?.rows[index];
  if (row === undefined || rowWords(row) === '') return false;
  return bindQuestionForm(screen, question) === undefined && bindQuestionForm(screen, question, index) !== undefined;
}

/**
 * The free-form row of this question's form when it already draws exactly this text — words typed by an earlier try that
 * stopped before Enter — or `undefined`. The row stands where the free-form row of the stored question would: right after
 * its options. It is read, never assumed: the form must bind with that row as the typed one, and the row must draw the whole text.
 */
export function standingWords(screen: QuestionScreen, question: RenderedQuestion, text: string): TypedRow | undefined {
  const index = (question.options ?? []).filter(option => compact(option.label) !== FREE_FORM_LABEL).length;
  const row = lastBlock(screen)?.rows[index];
  if (row === undefined || bindQuestionForm(screen, question, index) === undefined) return undefined;
  // Words of an EARLIER try are proof only when drawn whole and equal: the rest of a cut row may be other words.
  return drawsWhole(rowWords(row), text) ? { index, text } : undefined;
}

/**
 * Which pending question the live form is showing, or `undefined` when none of them is bound.
 *
 * When one question's text contains another's, both bind; the longer one is what the header shows.
 */
export function boundQuestionIndex(
  screen: QuestionScreen,
  questions: readonly RenderedQuestion[],
  /** The typed answers each question's tab is known to hold, by question index ({@link bindQuestionForm}'s `held`). */
  held: readonly (readonly string[])[] = [],
): number | undefined {
  let found: number | undefined;
  for (const [index, question] of questions.entries()) {
    if (bindQuestionForm(screen, question, undefined, held[index]) === undefined) continue;
    if (found === undefined || dense(question.question).length > dense(questions[found]?.question ?? '').length)
      found = index;
  }
  return found;
}

/**
 * THE COMPLETE SURFACE A FORM WAS BOUND TO: its ordered rows exactly as verified (a free-form row named
 * {@link FREE_FORM_LABEL}, a separate Submit row), not merely the options the transcript recorded. Every later input is
 * typed only while the pane still draws this, row for row, so a different prompt that quotes the question's text or
 * offers the same options among others of its own is not this form.
 */
export interface FormSurface {
  /** Every navigable row in Up/Down order, as {@link BoundQuestionForm.labels}. */
  readonly labels: readonly string[];
  /** The row that takes free-form text, when the form has one. */
  readonly freeForm: number | undefined;
  /** Whether a separate Submit row ends the page. */
  readonly submit: boolean;
  /** The typed answer a held row of this surface was verified against; absent unless the form was bound with one. */
  readonly held?: string;
}

export function surfaceOf(form: BoundQuestionForm): FormSurface {
  const held = form.heldRow === undefined ? undefined : form.labels[form.heldRow];
  return {
    labels: form.labels,
    freeForm: form.freeForm?.index,
    submit: form.submit !== undefined,
    ...(held === undefined ? {} : { held }),
  };
}

/** The text pasted into a form's inline free-form row: that row now draws it instead of its placeholder. */
export interface TypedRow {
  readonly index: number;
  readonly text: string;
}

/** Whether a row draws this text: all of it, or the start of it cut with an ellipsis. */
function drawsTyped(drawn: string | undefined, text: string): boolean {
  const shown = dense((drawn ?? '').replace(CHOSEN, ''));
  const wanted = dense(text);
  if (shown === '' || wanted === '') return false;
  return shown.endsWith('…') ? wanted.startsWith(shown.slice(0, -1)) && shown.length > 1 : shown === wanted;
}

/**
 * Whether a held row is the text the caller has evidence the tab holds: exactly it, or — when that evidence is itself a
 * review page's listing, which cuts a long answer with an ellipsis — the start it kept.
 */
function holdsText(row: string, text: string): boolean {
  const stem = dense(text);
  return drawsTyped(row, text) || (stem.length > 1 && stem.endsWith('…') && dense(row).startsWith(stem.slice(0, -1)));
}

/**
 * Whether the words just pasted are simply not drawn yet: the same form, every other row unchanged, and the typed row still
 * showing its placeholder or only the START of the words. A redraw that has not arrived is no different form, so the caller
 * may look again; any other change (the row turned into other words, a row gone) is not this and never heals.
 */
export function typedTextPending(
  screen: QuestionScreen,
  question: RenderedQuestion,
  surface: FormSurface,
  typed: TypedRow,
): boolean {
  if (surfaceStillShown(screen, question, surface)) return true;
  const row = lastBlock(screen)?.rows[typed.index];
  const form = bindQuestionForm(screen, question, typed.index, surface.held === undefined ? [] : [surface.held]);
  if (row === undefined || form === undefined) return false;
  const shown = dense(rowWords(row));
  const wanted = dense(typed.text);
  return (
    shown !== '' &&
    shown.length < wanted.length &&
    wanted.startsWith(shown) &&
    form.labels.every((label, index) => index === typed.index || label === surface.labels[index])
  );
}

/**
 * Whether the pane still draws exactly the form {@link surfaceOf} described, for this question.
 *
 * Row for row: the same count, the same labels in the same order, the same free-form and Submit rows. After text was
 * pasted into the inline free-form row that one row must draw the typed text; every other row is unchanged.
 */
export function surfaceStillShown(
  screen: QuestionScreen,
  question: RenderedQuestion,
  surface: FormSurface,
  typed?: TypedRow,
): boolean {
  const form = bindQuestionForm(screen, question, typed?.index, surface.held === undefined ? [] : [surface.held]);
  if (form === undefined) return false;
  if (form.labels.length !== surface.labels.length || (form.submit !== undefined) !== surface.submit) return false;
  if (typed === undefined)
    return (
      form.freeForm?.index === surface.freeForm && form.labels.every((label, row) => label === surface.labels[row])
    );
  const row = lastBlock(screen)?.rows[typed.index];
  return (
    row !== undefined &&
    drawsTyped(rowWords(row), typed.text) &&
    form.labels.every((label, row) => row === typed.index || label === surface.labels[row])
  );
}

/**
 * Whether every row of the live form is one the transcript recorded for this question or its free-form row. A form
 * whose rows were not verified beforehand (a tab not yet seen) is typed into only when it offers nothing else.
 *
 * `held` is the text this drive typed into that tab (or saw the review page list for it): the tab then draws it, marked
 * `✔`, in place of its `Type something.` row, and that one row is known too.
 */
export function showsOnlyKnownRows(screen: QuestionScreen, question: RenderedQuestion, held?: string): boolean {
  const form = bindQuestionForm(screen, question, undefined, held === undefined ? [] : [held]);
  if (form === undefined) return false;
  const options = (question.options ?? []).map(option => compact(option.label));
  // The free-form row is named FREE_FORM_LABEL and is the one row that is not an option; a foreign row keeps its own text.
  return form.labels.every(
    (label, row) => options.includes(label) || row === form.freeForm?.index || row === form.heldRow,
  );
}

/**
 * The live form's tab strip, bound to exactly these questions in order, or `undefined`.
 *
 * Bound only when the strip has one ticked-or-not tab per question, each named by that question's
 * header, and ends on the `✔ Submit` tab. A question without a header is matched by position alone.
 */
export function bindTabStrip(screen: QuestionScreen, questions: readonly RenderedQuestion[]): TabStrip | undefined {
  const block = lastBlock(screen);
  if (block === undefined) return undefined;
  const tabs = block.header.map(stripTabs).findLast(found => found !== undefined);
  if (tabs === undefined || tabs.length !== questions.length + 1) return undefined;
  const answered: boolean[] = [];
  for (const [index, question] of questions.entries()) {
    const tab = TAB.exec(tabs[index] ?? '')?.groups;
    if (tab === undefined || !tabNames(tab.label ?? '', question.header)) return undefined;
    answered.push(tab.mark === '☒');
  }
  return { answered };
}

function tabNames(label: string, header: string | undefined): boolean {
  if (header === undefined) return true;
  const shown = dense(label);
  // A header too long for its tab is cut with an ellipsis; what is left must still be its start.
  return shown.endsWith('…') ? dense(header).startsWith(shown.slice(0, -1)) : shown === dense(header);
}

/**
 * Claude's closing "Review your answers" page for exactly these questions, or `undefined`.
 *
 * Bound only when the page offers `Submit answers` as a row and is positively this form's: it names
 * every one of the questions, or the tab strip above it binds them (a page with a question still
 * unanswered lists only the answered ones). Choosing `Submit answers` is the one key that finishes a
 * form, so it is never pressed on a page that merely looks similar — and the driver presses it only
 * once {@link ReviewPage.shown} lists exactly the requested answers.
 */
export function bindReviewPage(screen: QuestionScreen, questions: readonly RenderedQuestion[]): ReviewPage | undefined {
  const block = lastBlock(screen);
  if (block === undefined) return undefined;
  if (!block.header.some(line => /review your answers/iu.test(line))) return bindListedReview(screen, block, questions);
  if (
    !questions.every(question => shows(block.header, question.question)) &&
    bindTabStrip(screen, questions) === undefined
  )
    return undefined;
  const items = reviewed(block.header);
  const indexOf = (item: ReviewItem): number =>
    questions.findIndex(question => dense(question.question) === dense(item.question));
  // A page listing a question this form does not have is some other form's review.
  if (items.some(item => indexOf(item) < 0)) return undefined;
  const submit = block.rows.findIndex(row => /^submit answers$/iu.test(row.text));
  if (submit < 0) return undefined;
  const cursor = block.rows.findIndex(row => row.cursor);
  return {
    cursor: cursor >= 0 ? cursor : undefined,
    submit,
    shown: questions.map((_, index) => items.find(item => indexOf(item) === index)?.answer),
  };
}

/** What the last page lists for a part that holds no answer. A typed answer may read the same, so the strip's tick decides. */
const NOT_ANSWERED = 'Not answered';

/**
 * 2.1.358's last page: no title and no warning, only the strip, one `Part 1:  Blue` line for EVERY part and the rows
 * `1. Submit answers` and `2. Cancel`. It is known by what it LISTS — the tab strip binds exactly these questions, every
 * one has a header, each question has its line, in order, and the rows are those two — never by what it lacks. A part
 * with no answer is listed as `Not answered` and its tab carries no tick; those two must agree. A part whose tab IS ticked
 * lists what it holds, and a typed answer that reads `Not answered` is that answer, not an empty part. Enter on
 * `Submit answers` sends the form with such a part empty, so a page that disagrees with its own strip is not read.
 */
function bindListedReview(
  screen: QuestionScreen,
  block: Block,
  questions: readonly RenderedQuestion[],
): ReviewPage | undefined {
  const strip = bindTabStrip(screen, questions);
  if (strip === undefined || questions.some(question => question.header === undefined)) return undefined;
  if (block.rows.length !== 2 || !/^submit answers$/iu.test(block.rows[0]?.text ?? '')) return undefined;
  if (!/^cancel$/iu.test(block.rows[1]?.text ?? '')) return undefined;
  const top = block.header.findLastIndex(line => stripTabs(line) !== undefined);
  const listed: { part: string; answer: string }[] = [];
  for (const line of block.header.slice(top + 1)) {
    const text = line.trim();
    if (text === '') continue;
    const part = /^(?<part>.+?):\s{2,}(?<answer>\S.*)$/u.exec(text)?.groups;
    const last = listed.at(-1);
    // A long answer breaks over lines: what follows a part's line, with no part of its own, belongs to it. Nothing is taken
    // on trust: the whole text is what the drive compares with the answer it gave.
    if (part === undefined && last !== undefined) last.answer = `${last.answer} ${text}`;
    else if (part?.part !== undefined && part.answer !== undefined)
      listed.push({ part: part.part, answer: part.answer });
    else return undefined;
  }
  if (listed.length !== questions.length) return undefined;
  const shown: (string | undefined)[] = [];
  for (const [index, entry] of listed.entries()) {
    if (!tabNames(entry.part, questions[index]?.header)) return undefined;
    const ticked = strip.answered[index] === true;
    if (!ticked && entry.answer !== NOT_ANSWERED) return undefined;
    shown.push(ticked ? entry.answer : undefined);
  }
  const cursor = block.rows.findIndex(row => row.cursor);
  return { cursor: cursor >= 0 ? cursor : undefined, submit: 0, shown };
}

interface ReviewItem {
  question: string;
  answer: string | undefined;
}

/** The `● question` / `→ answer` pairs a review page lists, wrapped lines joined. */
function reviewed(header: readonly string[]): readonly ReviewItem[] {
  const items: ReviewItem[] = [];
  let inside = false;
  for (const line of header) {
    const text = line.replace(GUTTER, '').trim();
    if (/^review your answers$/iu.test(text)) inside = true;
    else if (!inside || text === '' || text.startsWith('⚠')) continue;
    else if (/^ready to submit/iu.test(text)) break;
    else if (text.startsWith('●')) items.push({ question: text.slice(1), answer: undefined });
    else {
      const item = items.at(-1);
      if (item === undefined) continue;
      if (text.startsWith('→')) item.answer = text.slice(1).trim();
      else if (item.answer === undefined) item.question += ` ${text}`;
      else item.answer += ` ${text}`;
    }
  }
  return items;
}

/**
 * Whether a review page lists exactly this answer for its question.
 *
 * Several choices are listed comma-separated, in the form's own order or the order they were given;
 * a long typed answer cut with an ellipsis must still be the start of what was asked for.
 */
export function reviewShowsAnswer(
  shown: string | undefined,
  question: RenderedQuestion,
  answer: StructuredQuestionAnswer,
): boolean {
  if (shown === undefined) return false;
  const listed = dense(shown);
  const wanted =
    answer.kind === 'other'
      ? [answer.text]
      : [
          (question.options ?? [])
            .map(option => option.label)
            .filter(label => answer.labels.includes(label))
            .join(','),
          answer.labels.join(','),
        ];
  return wanted.some(text =>
    listed.endsWith('…') ? dense(text).startsWith(listed.slice(0, -1)) : dense(text) === listed,
  );
}

/** The line a free-form page takes its text on: Type your answer: ▌ */
const PAGE_ENTRY = /^\s*(?:[❯›>]\s*)?type your (?:own )?answer\b[\s:：]*(?<rest>.*)$/iu;

/**
 * The text-entry page Enter on a plain `Other` row opens, positively read — or `false`.
 *
 * It is the question as the page's whole heading and ONE entry line (`Type your answer`, then the cursor), and nothing
 * else: no numbered rows, no footer, no second paragraph. After text was pasted the entry line draws that text and no
 * marker, in full or cut with an ellipsis. A dialog that merely quotes the question is not this page.
 */
export function freeFormPageShown(screen: QuestionScreen, question: RenderedQuestion, typed?: string): boolean {
  const content = screen.lines.slice(screen.visibleFrom).filter(line => line.trim() !== '' && !RULE.test(line));
  const entry = content.at(-1)?.replace(GUTTER, '');
  if (entry === undefined || lastBlock(screen) !== undefined) return false;
  const marker = PAGE_ENTRY.exec(entry)?.groups;
  const heading = content.slice(0, -1);
  if (marker === undefined && typed === undefined) return false;
  const rest = (marker?.rest ?? entry.replace(/^\s*[❯›>]\s*/u, '')).replace(/[█▌▏_\s]+$/u, '');
  if (typed === undefined ? rest !== '' : !drawsTyped(rest, typed)) return false;
  return headerIs(heading, question);
}

/**
 * The live form block as an INPUT BOUNDARY reads it, before any text identifies which question it is.
 *
 * `cursors` counts every row that carries the selection marker (a Submit row included): exactly one is a cursor that is
 * positively read, none or several is an unknown selection, and an unknown selection is never typed into. `rows` counts
 * the numbered rows (the Submit row is not one). `undefined` when the screen shows no numbered form at all.
 */
export interface FormFrame {
  readonly rows: number;
  readonly cursors: number;
  /** The navigation index of the one cursor, or `undefined` unless exactly one is shown. */
  readonly cursor: number | undefined;
}

export function formFrame(screen: QuestionScreen): FormFrame | undefined {
  const block = lastBlock(screen);
  if (block === undefined) return undefined;
  const onRows = block.rows.filter(row => row.cursor).length;
  const onSubmit = block.submit?.cursor === true;
  const cursors = onRows + (onSubmit ? 1 : 0);
  const index =
    onRows === 1 ? block.rows.findIndex(row => row.cursor) : onSubmit && onRows === 0 ? block.rows.length : -1;
  return { rows: block.rows.length, cursors, cursor: cursors === 1 && index >= 0 ? index : undefined };
}

/** Key hints only a question form's own footer draws: a pane showing one is a form, whatever its cursor or top looks like. */
const FORM_FOOTER =
  /enter to (?:select|submit)|to (?:add|clear) notes|keys to navigate|to navigate questions|esc to cancel/iu;

/**
 * Whether the visible screen shows ANY numbered question surface: a numbered row that carries the selection marker, or
 * numbered rows with a form's own key hints below them (a Submit row that holds the selection counts too). Complete or not — a form whose cursor is gone, or whose top (and
 * so its first rows) has scrolled out of the capture, is still a form that owns the pane, and its footer is not a running turn.
 */
export function numberedFormShown(screen: QuestionScreen): boolean {
  const visible = screen.lines.slice(screen.visibleFrom);
  let last = -1;
  let cursor = false;
  for (const [index, line] of visible.entries()) {
    const row = numbered(line);
    if (row.number === 0) continue;
    last = index;
    cursor ||= row.cursor;
  }
  return (
    (last >= 0 && (cursor || visible.slice(last + 1).some(line => FORM_FOOTER.test(line)))) ||
    (formFrame(screen)?.cursors ?? 0) > 0
  );
}

/** Whether the live form's own header (not a row, not scrollback above its border) is exactly this question. */
export function formHeaderShows(screen: QuestionScreen, question: RenderedQuestion): boolean {
  const block = lastBlock(screen);
  return block !== undefined && headerIs(block.form, question);
}

/** The question a live Claude form asks, read off the screen alone (no hook payload, no transcript). */
export interface OpenForm {
  readonly header?: string;
  readonly question: string;
  readonly options: readonly { readonly label: string; readonly description?: string }[];
  readonly multiple: boolean;
}

/** Claude's own footer under a question form: a permission prompt or a numbered list in prose never draws both hints. */
const QUESTION_FOOTER = [/enter to (?:select|submit|confirm)|space to toggle/iu, /esc to cancel/iu] as const;
/** How far below its last row a form's footer may sit (a `Chat about this` row, a rule and a blank line come first). */
const FOOTER_REACH = 12;

/**
 * The structured question Claude is asking on this screen, or `undefined` when the screen shows none.
 *
 * POSITIVE EVIDENCE ONLY, so an ordinary numbered list (a plan, a changelog, an answer to a question) is never read as
 * a question: the form's own structural top (a rule, then Claude's tab strip or its `☐ Header` chip), exactly one
 * selection cursor on the rows, and Claude's own footer (`Enter to select`, `Esc to cancel`) below them. A permission
 * prompt or dialog is the runner's reader's to claim first, not this one's. The free-form row is Claude's own and is
 * not an option. A tabbed form of several questions shows one tab at a time, so only the visible question is read;
 * its header is left out because the strip does not say which tab is open.
 */
export function readOpenForm(screen: QuestionScreen): OpenForm | undefined {
  const block = lastBlock(screen);
  const last = block?.rows.at(-1);
  if (block === undefined || block.form === undefined || last === undefined || formFrame(screen)?.cursors !== 1)
    return undefined;
  const below = screen.lines.slice(last.line + 1, last.line + 1 + FOOTER_REACH).join('\n');
  if (!QUESTION_FOOTER.every(hint => hint.test(below))) return undefined;
  const form = block.form.filter(line => line.trim() !== '');
  const first = form[0] ?? '';
  const strip = stripTabs(first);
  const chip = strip === undefined && !GUTTER.test(first) ? chipLabel(first) : undefined;
  if (strip === undefined && chip === undefined) return undefined;
  const header = strip?.length === 2 ? TAB.exec(strip[0] ?? '')?.groups?.label : chip;
  const question = compact(
    form
      .slice(1)
      .map(line => line.replace(GUTTER, ''))
      .join(' '),
  );
  const options = block.rows
    .filter(row => !FREE_FORM_ROWS.some(free => free.pattern.test(row.text)))
    .map(row => {
      const description = compact(row.continuation.join(' '));
      return { label: row.text, ...(description === '' ? {} : { description }) };
    });
  if (question === '' || options.length === 0) return undefined;
  return {
    ...(header === undefined ? {} : { header }),
    question,
    options,
    multiple: block.rows.some(row => row.checked !== undefined),
  };
}
