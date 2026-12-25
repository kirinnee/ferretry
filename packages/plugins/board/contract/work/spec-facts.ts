/**
 * THE FACTS A SPEC STATES (`work-model.md` "Spec", wiring E3'): what approval and the phase moves read from the spec text,
 * and from nothing a caller hands in.
 *
 * `approvalInputOf` is the one place the approval input is DERIVED from the parsed spec (act steps and their undo, the stated
 * bound, the `Decisions` marks) so a writer cannot claim "no new decision" or "every step has an undo" (reviewer items A4, A5).
 * Every reader goes through `specSection` / `specSectionList` / `specSectionGroups`, so none can disagree with the validator
 * about a heading. EVERY fact that cannot be read is read in the direction that ASKS the owner:
 * - an act is reversible only in the strict form (`act-form.ts`): numbered steps, each with its own `Undo: <instruction>` line;
 *   anything else (a fenced or prose step, a step with no `Undo:` line, "rollback" in a check) is `no undo`;
 * - an act spec whose `Steps` holds no readable step, or any line the reader cannot place, adds a step with no undo;
 * - a `Decisions` row with no mark, a `(new)` mark anywhere in a row or a paragraph, or a paragraph that is not a row is `new`;
 * - a find-out's `Bound` is bounded only in the strict form (`bound-form.ts`): labelled `Time:` (and optional `Money:`) lines and nothing else.
 */
import type { ApprovalInput, Autonomy, DecisionSource, Idea } from './approval.ts';
import { DECISION_SOURCES } from './approval.ts';
import type { RiskTag, WorkKind } from './kinds.ts';
import { addedIn } from './plan-added.ts';
import {
  indentOf,
  specFirstSectionWords,
  specSection,
  specSectionCount,
  specSectionGroups,
  specSectionScan,
} from './spec.ts';

/** A step that says there is no way back: "no undo", "undo: none", "irreversible", "cannot be undone". */
const NO_UNDO =
  /\bno[ -]undo\b|\bundo\s*[:=—–-]?\s*(?:none|n\/a|nothing|no|impossible|not possible)\b|\birreversible\b|\bcannot be (?:undone|reversed)\b|\bcan(?:'|’)?t be (?:undone|reversed)\b/iu;
/** A section that says "none" (the `Proven check` of a make spec) says nothing. */
const NO_BOUND = /^(?:none|n\/a|no bound|unbounded|unlimited|tbd)\b/iu;
/** What an undo clause may hold and still say nothing: "TBD", "n/a", "unknown", "?", nothing at all. */
const PLACEHOLDER =
  /^(?:tbd|tba|todo|to\s+do|n\/?a|na|none|no|nothing|unknown|unsure|unclear|not\s+(?:known|sure|decided|applicable|needed|required|relevant|possible|available|yet\s+\w+)|n\.\s?a\.?|to\s+be\s+(?:decided|determined|defined|confirmed|written)|\?+|-+|…|\.{2,}|)$/iu;
const SOURCES: readonly string[] = DECISION_SOURCES;
const MARK = /(?:^|[\s[(:—–-])(owner|lead|rule|new)[\])\s.,;]*$/iu;
/** A row that says there is nothing decided: no decision to ask about. It is the WHOLE sentence: "None of the templates cover it" is a decision. */
const NO_DECISION = /^[-*+\s]*(?:none|n\/a|nothing|no\s+decisions?(?:\s+(?:needed|required|yet))?)[\s.!,;:]*$/iu;
/** A `(new)` mark written anywhere in a row, however the row ends. */
const NEW_MARK = /[([]\s*new\s*[)\]]/iu;

/** Whether a row says there is nothing decided: an explicit `(new)` mark wins first, and only a whole-sentence sentinel counts. */
const saysNoDecision = (words: string): boolean =>
  !NEW_MARK.test(words) && NO_DECISION.test(words.replace(/[*_`]/gu, '').trim());

/** An undo clause that holds no instruction: a placeholder ("TBD", "not applicable") or no letter or digit at all (a lone dash). */
const saysNothing = (text: string): boolean => PLACEHOLDER.test(text) || !/[\p{L}\p{N}]/u.test(text);

/** What a clause says once its emphasis and closing stop are gone: a placeholder ("TBD") or an instruction. */
const clauseWords = (clause: string | undefined): string =>
  (clause ?? '')
    .replace(/[*_`]/gu, '')
    .trim()
    .replace(/[.!]+$/u, '');

/**
 * A TOP-LEVEL numbered step: `1. words` or `1) words`, indented 0 to 3 spaces (Markdown's own limit: four or more is an indented
 * code block, or a nested item, never a step of this list).
 */
const STEP_LINE = /^( {0,3})([0-9]{1,9}[.)])([ \t]+)(\S.*?)[ \t]*$/u;
/** How far a code block is indented past the words of the step it sits in (Markdown: four columns). */
const CODE_INDENT = 4;
/** A step's labelled line: `Undo: words` or `Check: words`, with an optional list marker (`- Undo: ...`). The label is case-insensitive. */
const STEP_LABEL = /^([ \t]*)(?:([-*+])([ \t]+))?(undo|check)[ \t]*:[ \t]*(.*?)[ \t]*$/iu;
/**
 * Step words that open a block of their own, so there is no paragraph for a later line to continue: a fence, a heading, a list
 * (a bare marker too), a quote or raw HTML (`<`, `>`), a thematic break. What follows them is no step's Undo line.
 */
const OPENS_BLOCK =
  /^(?:`{3,}|~{3,}|#{1,6}(?:[ \t]|$)|[-*+](?:[ \t]|$)|[0-9]{1,9}[.)](?:[ \t]|$)|[<>]|([-*_])(?:[ \t]*\1){2,}[ \t]*$)/u;

/** The columns a list marker's padding spans, measured from the marker's own end (a tab advances to the next four-column stop). */
const paddingAfter = (markerEnd: number, padding: string): number =>
  indentOf(' '.repeat(markerEnd) + padding) - markerEnd;

/** The expanded padding after a label's own list marker (`- Undo:`), measured from the marker's real column; none without a marker. */
const labelPaddingOf = (label: RegExpExecArray): number =>
  label[2] === undefined ? 0 : paddingAfter(indentOf(label[1] ?? '') + 1, label[3] ?? '');

interface StepRead {
  /** The column the step's own words start in: a line after a blank line belongs to the step only from here. */
  readonly content: number;
  readonly lines: string[];
  readonly undos: string[];
  checks: number;
}

/**
 * THE STEPS of an `act` spec, read from the section scanner's own line classification (the one the validator fills `Steps`
 * from), so a fenced line is never a step for one reader and nothing for the other.
 *
 * The form follows MARKDOWN BLOCKS, so what the owner reads is what is read: the steps are a real top-level ordered list (an
 * indented code block, four or more spaces outside a list item, is no step), the `Steps` heading appears ONCE (a second `## Steps`
 * holds a step apart from its `Undo:`), and a labelled line after a blank line still sits inside its step (indented under its
 * words). A label four columns past the words, or whose own list marker is padded past four columns, is a code block. Anything
 * else is unreadable.
 *
 * A step is REVERSIBLE only in the strict form (`act-form.ts`): a numbered line, then its own `Undo: <instruction>` line (one
 * only; a real instruction, not a placeholder) and optionally one `Check:` line; nothing in its words says "no undo" or "cannot
 * be undone". NO other word counts: "rollback" in a check is no undo. Anything the reader cannot place (a fence, prose, a line
 * that is not a numbered step or a `Check:` / `Undo:` line, a comment beside words, text before the first step) adds ONE step
 * with no undo, and a section with no readable step is one step with no undo: every shape the reader cannot read ASKS the owner.
 */
const stepsOf = (markdown: string): ApprovalInput['steps'] => {
  const lines = specSectionScan(markdown, 'Steps');
  if (lines === undefined) return [{ undo: false }];
  const steps: StepRead[] = [];
  let unreadable = specSectionCount(markdown, 'Steps') !== 1;
  let afterBlank = false;
  // The content column of a bullet label (`- Check:`) that sat left of its step's words and so ended the numbered list: later
  // columns in this step count from that bullet, so a label after a blank line is a code block of it. Unset on each new step.
  let bulletContent: number | undefined;
  for (const line of lines) {
    if (line.fenced || line.delimiter) {
      unreadable = true;
      continue;
    }
    if (line.text.trim() === '') {
      afterBlank = true;
      continue;
    }
    const blankBefore = afterBlank;
    afterBlank = false;
    if (line.text !== line.source) {
      unreadable = true;
      continue;
    }
    const step = STEP_LINE.exec(line.text);
    const label = STEP_LABEL.exec(line.text);
    const current = steps[steps.length - 1];
    if (step !== null) {
      const marker = (step[1] ?? '').length + (step[2] ?? '').length;
      // Padding tabs advance from the marker's column, not from column zero (CommonMark's four-column stops).
      const padding = paddingAfter(marker, step[3] ?? '');
      // More than four expanded padding columns makes the item's words an indented code block, and words that open a fence,
      // a heading or a nested list are not the step's own text. Nothing in that item, including a following Undo label,
      // can certify a reversible step. A step indented to or past the previous step's words (or a bullet's) is that step's text.
      const nestedUnder =
        current !== undefined && (step[1] ?? '').length >= Math.min(bulletContent ?? current.content, current.content);
      if (nestedUnder || padding > CODE_INDENT || OPENS_BLOCK.test(step[4] ?? '')) unreadable = true;
      const content = marker + padding;
      bulletContent = undefined;
      steps.push({ content, lines: [line.text], undos: [], checks: 0 });
    } else if (current === undefined || label === null) unreadable = true;
    // Right after the words (no blank line) a label may sit under the step at any column: Markdown keeps it in the step's
    // paragraph. After a blank line it must sit under the step's words; four more columns past them is a code block, always.
    else if (
      (blankBefore && (bulletContent !== undefined || indentOf(line.text) < current.content)) ||
      indentOf(line.text) >= current.content + CODE_INDENT
    )
      unreadable = true;
    else if (labelPaddingOf(label) > CODE_INDENT) unreadable = true;
    else {
      current.lines.push(line.text);
      if (label[2] !== undefined && indentOf(line.text) < current.content)
        bulletContent = indentOf(label[1] ?? '') + 1 + labelPaddingOf(label);
      if ((label[4] ?? '').toLowerCase() === 'undo') current.undos.push(clauseWords(label[5]));
      else current.checks += 1;
    }
  }
  const read = steps.map(step => ({
    undo:
      step.undos.length === 1 &&
      step.checks <= 1 &&
      !saysNothing(step.undos[0] ?? '') &&
      !NO_UNDO.test(step.lines.join(' ')),
  }));
  return unreadable || read.length === 0 ? [...read, { undo: false }] : read;
};

const sourceOf = (words: string): DecisionSource => {
  if (NEW_MARK.test(words)) return 'new';
  const found = MARK.exec(words)?.[1]?.toLowerCase();
  return found !== undefined && SOURCES.includes(found) ? (found as DecisionSource) : 'new';
};

/**
 * The `Decisions` rows, each in its words and with its mark: a list item is a row (its own lines decide its mark), a paragraph line is
 * a row too, and a row with no recognisable mark is `new` (not traceable to anyone). A decision another plugin added (`plan-added.ts`) is one more.
 */
const decisionRows = (markdown: string): readonly { readonly words: string; readonly source: DecisionSource }[] => {
  const added = addedIn(markdown).flatMap(line =>
    line.decision === true ? [{ words: line.text, source: 'new' as const }] : [],
  );
  const read = specSectionGroups(markdown, 'Decisions');
  if (read === undefined) return added;
  return [
    ...read.groups
      .filter(group => !saysNoDecision(group.text))
      .map(group => ({
        words: group.lines.join(' '),
        source: group.lines.some(line => NEW_MARK.test(line)) ? ('new' as const) : sourceOf(group.text),
      })),
    ...read.prose.filter(line => !saysNoDecision(line)).map(line => ({ words: line, source: sourceOf(line) })),
    ...added,
  ];
};

/** The marks of the `Decisions` rows. */
const decisionsOf = (markdown: string): readonly DecisionSource[] => decisionRows(markdown).map(row => row.source);

const EVERY_NEW_MARK = new RegExp(NEW_MARK.source, 'giu');
/** One line of words with no stop at its end. Read from the end once, so a very long run of stops costs no time. */
const unended = (text: string): string => {
  const line = text.replace(/\s+/gu, ' ').trim();
  let end = line.length;
  while (end > 0 && ' .,;'.includes(line[end - 1] ?? '')) end -= 1;
  return line.slice(0, end);
};

/** A row in its own words, without a `(new)` or a `new` at its end. */
const plainRow = (words: string): string =>
  unended(unended(words.replace(EVERY_NEW_MARK, ' ').replace(/`|\*\*/gu, '')).replace(/ ?[:—–] ?new$/iu, ''));

/** Every row that counts as `new`, marked or not, in its own words without the mark: what a person is told was decided. */
export const newDecisionsIn = (markdown: string): readonly string[] =>
  decisionRows(markdown)
    .filter(row => row.source === 'new')
    .map(row => plainRow(row.words));

/** A known mark a ferret wrote at the FRONT of a row: `owner: …`, `**rule:** …`, `(new) …`. A dash goes with it only before a space: `--force` is a word. */
const FRONT_MARK =
  /^[\s*_`]*(?:[[(]\s*(owner|lead|rule|new)\s*[)\]]|(owner|lead|rule|new)[\s*_`]*:)[*_`]*\s*(?:[:—–-]+\s+)?/iu;

/**
 * The rows to SHOW the owner as decisions not made yet, in the plan's own words: {@link newDecisionsIn} without the rows that say
 * `owner:` or `rule:` at their front (a `lead:` row stays: the ferret decided it). For words on a screen ALONE. Who is asked is still read
 * with the strict mark at the END, where such a row counts as new, so a mark at the front never saves a yes.
 */
export const undecidedIn = (markdown: string): readonly string[] =>
  decisionRows(markdown).flatMap(row => {
    if (row.source !== 'new') return [];
    const front = FRONT_MARK.exec(row.words);
    const mark = (front?.[1] ?? front?.[2])?.toLowerCase();
    const saysNew = NEW_MARK.test(row.words) || MARK.exec(row.words)?.[1]?.toLowerCase() === 'new';
    return (mark === 'owner' || mark === 'rule') && !saysNew ? [] : [plainRow(row.words.replace(FRONT_MARK, ''))];
  });

/** One labelled line: `Time: 20 minutes`, `money : none`. The label is case-insensitive; spaces around the colon and the line are fine. */
const LABELLED_LINE = /^[ \t]*(time|money)[ \t]*:[ \t]*(.*?)[ \t]*$/iu;
/** A positive number of minutes or hours (a decimal point, no other form): `20 minutes`, `1.5 hours`, `1 hour`. */
const TIME_VALUE = /^([0-9]+(?:\.[0-9]+)?)[ \t]*(minutes?|hours?)$/iu;
/** `none`, or an amount: a number then a three-letter currency code (`5 USD`), or a currency sign then a number (`$5`). */
const MONEY_VALUE = /^(?:none|[0-9]+(?:\.[0-9]+)?[ \t]*[a-z]{3}|[$€£][ \t]*[0-9]+(?:\.[0-9]+)?)$/iu;
const MINUTES_PER_HOUR = 60;
const MICRO = 1e6;

/**
 * THE CAP a find-out's `Bound` section states, or `undefined` when it is NOT bounded: the one set of Bound facts, read from the
 * section scanner's own classification (`specSectionScan`) by every caller (the approval input, a write, a supersede), so no
 * second reader can disagree about a fence or a comment.
 *
 * The section must be in the STRICT form (`bound-form.ts`): nothing but blank lines, whole-line comments and labelled lines,
 * `Time: <number> <minutes|hours>` (required, positive) and optionally `Money: <amount>` or `Money: none`, at most one line per label.
 * Everything else is NOT bounded: prose, a bullet or bold label, any line the scanner put in a code fence or read as a fence
 * delimiter (a fence opened after a comment on the same line included), a line that holds a comment AND words, a second `Time` or
 * `Money` line, a missing `Time`, a zero or a unit that is not minutes or hours. Label case and spaces around the colon and the
 * line are accepted; nothing else is. The cap is canonical (`1 hour` and `60 minutes` are one cap), so two specs can be compared.
 */
const specBoundCap = (markdown: string): string | undefined => {
  const lines = specSectionScan(markdown, 'Bound');
  if (lines === undefined) return undefined;
  const seen = new Map<string, string>();
  for (const line of lines) {
    if (line.fenced || line.delimiter) return undefined;
    if (line.text.trim() === '') continue;
    if (line.text !== line.source) return undefined;
    const labelled = LABELLED_LINE.exec(line.text);
    const label = labelled?.[1]?.toLowerCase();
    const value = labelled?.[2] ?? '';
    if (label === undefined || seen.has(label)) return undefined;
    if (label === 'time') {
      const time = TIME_VALUE.exec(value);
      const amount = Number(time?.[1]);
      if (time === null || amount <= 0) return undefined;
      const minutes = (time[2] ?? '').toLowerCase().startsWith('h') ? amount * MINUTES_PER_HOUR : amount;
      seen.set(label, String(Math.round(minutes * MICRO) / MICRO));
    } else if (MONEY_VALUE.test(value)) seen.set(label, value.toLowerCase().replace(/[ \t]+/gu, ''));
    else return undefined;
  }
  const time = seen.get('time');
  return time === undefined ? undefined : `time=${time}m;money=${seen.get('money') ?? 'none'}`;
};

/** Whether the `Bound` section is in the strict form (it states a cap). */
export const boundStatedIn = (markdown: string): boolean => specBoundCap(markdown) !== undefined;

/**
 * Whether a replacement CROSSED the bound of the spec it replaces: the old spec stated a cap and the new one states none (no
 * `Bound`, or not in the strict form) or a different one. A spec that stated no cap had no bound to cross.
 */
export const boundMoved = (before: string, after: string): boolean => {
  const was = specBoundCap(before);
  return was !== undefined && was !== specBoundCap(after);
};

/** What a spec says about the phases after it: whether it splits (a `Plans` section) and whether it has a proof check. */
export const specPhaseFacts = (
  kind: WorkKind,
  markdown: string,
): { readonly splits: boolean; readonly hasProvenCheck: boolean } => {
  const plans = specSection(markdown, 'Plans');
  const proof = specSection(markdown, 'Proven check');
  return {
    splits: plans !== undefined && plans !== '',
    hasProvenCheck: kind === 'make' && proof !== undefined && proof !== '' && !NO_BOUND.test(proof),
  };
};

/**
 * The spec's intent: its first real section's words (read by the validator's own scanner: a `## Example` heading inside a code
 * block or a comment is not a section; a section with no words is passed over). The text the owner is asked about when the spec is long.
 */
export const specIntent = (markdown: string, maxChars = 600): string => {
  const words = specFirstSectionWords(markdown) ?? '';
  return words.length <= maxChars ? words : `${words.slice(0, maxChars - 1).trimEnd()}…`;
};

/** What the service knows beyond the text: the task's idea, its topic's word, its risk tags, and whether a bound was crossed. */
export interface ApprovalFacts {
  readonly kind: WorkKind;
  readonly subject: ApprovalInput['subject'];
  readonly idea: Idea;
  readonly autonomy: Autonomy;
  readonly riskTags: readonly RiskTag[];
  readonly crossedBound: boolean;
  /** The task is the mitigation an emergency's triage made (E2's recorded `origin`). */
  readonly mitigation: boolean;
  /** A make task that is {@link tinyAndClear} and whose loop decision says yes (the service reads the decision file). */
  readonly tinyWithLoop?: boolean;
}

/** The triage facts the tiny test reads (a stored triage record has more). */
export interface TinyFacts {
  readonly size: string;
  readonly risk: { readonly level: string; readonly tags: readonly unknown[] };
  readonly emergency: boolean;
  readonly discovery: unknown;
  readonly assumptions: readonly { readonly blocking: boolean }[];
}

/**
 * Tiny, low risk, no risk tag, no emergency, no discovery and no blocking assumption: the one test both the quick path (no loop) and
 * the tiny-with-loop path (a three-line plan, no yes) stand on. An unreadable fact never counts as tiny.
 */
export const tinyAndClear = (triage: TinyFacts | undefined): boolean =>
  triage !== undefined &&
  triage.size === 'tiny' &&
  triage.risk.level === 'low' &&
  triage.risk.tags.length === 0 &&
  !triage.emergency &&
  triage.discovery === null &&
  !triage.assumptions.some(assumption => assumption.blocking);

/** The approval input for a spec: the task's facts plus everything the text says. Nothing here comes from the caller's claim. */
export const approvalInputOf = (facts: ApprovalFacts, markdown: string): ApprovalInput => ({
  kind: facts.kind,
  subject: facts.subject,
  idea: facts.idea,
  autonomy: facts.autonomy,
  decisions: [...decisionsOf(markdown)],
  crossedBound: facts.crossedBound,
  steps: facts.kind === 'act' ? [...stepsOf(markdown)] : [],
  riskTags: [...facts.riskTags],
  boundStated: facts.kind === 'find-out' && boundStatedIn(markdown),
  mitigation: facts.mitigation,
  ...(facts.tinyWithLoop === true ? { tinyWithLoop: true } : {}),
});
