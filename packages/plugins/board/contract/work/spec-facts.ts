/**
 * THE FACTS A SPEC STATES (`work-model.md` "Spec", wiring E3'): what approval and the phase moves read from the spec text,
 * and from nothing a caller hands in.
 *
 * `approvalInputOf` is the one place the approval input is DERIVED from the parsed spec (act steps and their undo, the stated
 * bound, the `Decisions` marks) so a writer cannot claim "no new decision" or "every step has an undo" (reviewer items A4, A5).
 * Every reader goes through `specSection` / `specSectionList` / `specSectionGroups`, so none can disagree with the validator
 * about a heading. EVERY fact that cannot be read is read in the direction that ASKS the owner:
 * - a step is `no undo` unless its own lines say how to undo it (and none of them says there is none);
 * - an act spec whose `Steps` holds no readable step has one step with no undo;
 * - a `Decisions` row with no mark, a `(new)` mark anywhere in a row or a paragraph, or a paragraph that is not a row is `new`;
 * - a find-out's `Bound` is bounded only in the strict form (`bound-form.ts`): labelled `Time:` (and optional `Money:`) lines and nothing else.
 */
import type { ApprovalInput, Autonomy, DecisionSource, Idea } from './approval.ts';
import { DECISION_SOURCES } from './approval.ts';
import type { RiskTag, WorkKind } from './kinds.ts';
import { specFirstSectionWords, specSection, specSectionGroups, specSectionLines } from './spec.ts';

/** A step that says there is no way back: "no undo", "undo: none", "irreversible", "cannot be undone". */
const NO_UNDO =
  /\bno[ -]undo\b|\bundo\s*[:=—–-]?\s*(?:none|n\/a|nothing|no|impossible|not possible)\b|\birreversible\b|\bcannot be (?:undone|reversed)\b|\bcan(?:'|’)?t be (?:undone|reversed)\b/iu;
/** A step that says how to undo it: an `undo` clause, a rollback, a revert or a restore. */
const HAS_UNDO = /\b(?:undo|rollback|roll back|revert|restore)\b/iu;
/** A section that says "none" (the `Proven check` of a make spec) says nothing. */
const NO_BOUND = /^(?:none|n\/a|no bound|unbounded|unlimited|tbd)\b/iu;
/** What an undo clause may hold and still say nothing: "TBD", "n/a", "unknown", "?", nothing at all. */
const PLACEHOLDER =
  /^(?:tbd|tba|todo|to\s+do|n\/?a|na|none|no|nothing|unknown|unsure|unclear|not\s+(?:known|sure|decided|yet\s+\w+)|to\s+be\s+(?:decided|determined|defined|confirmed|written)|\?+|-+|…|\.{2,}|)$/iu;
/** An undo, rollback, revert or restore LABEL and what follows it, up to the end of its sentence. */
const UNDO_CLAUSE = /\b(?:undo|rollback|roll back|revert|restore)\b\s*[:=—–-]\s*([^;\n]*?)(?:[.!](?=\s|$)|;|$)/giu;
const SOURCES: readonly string[] = DECISION_SOURCES;
const MARK = /(?:^|[\s[(:—–-])(owner|lead|rule|new)[\])\s.,;]*$/iu;
/** A row that says there is nothing decided: no decision to ask about. It is the WHOLE sentence: "None of the templates cover it" is a decision. */
const NO_DECISION = /^[-*+\s]*(?:none|n\/a|nothing|no\s+decisions?(?:\s+(?:needed|required|yet))?)[\s.!,;:]*$/iu;
/** A `(new)` mark written anywhere in a row, however the row ends. */
const NEW_MARK = /[([]\s*new\s*[)\]]/iu;

/** Whether a row says there is nothing decided: an explicit `(new)` mark wins first, and only a whole-sentence sentinel counts. */
const saysNoDecision = (words: string): boolean =>
  !NEW_MARK.test(words) && NO_DECISION.test(words.replace(/[*_`]/gu, '').trim());

/** Whether a step's words say how to undo it: an undo word, no "no undo", and no undo clause left unresolved ("Undo: TBD"). */
const undoable = (words: string): boolean => {
  if (!HAS_UNDO.test(words) || NO_UNDO.test(words)) return false;
  for (const clause of words.matchAll(UNDO_CLAUSE)) {
    if (
      PLACEHOLDER.test(
        (clause[1] ?? '')
          .replace(/[*_`]/gu, '')
          .trim()
          .replace(/[.!]+$/u, ''),
      )
    )
      return false;
  }
  return true;
};

/** The acts steps of an `act` spec: one per top-level item (its own lines decide its undo), one per prose line that says no undo. */
const stepsOf = (markdown: string): ApprovalInput['steps'] => {
  const read = specSectionGroups(markdown, 'Steps');
  if (read === undefined) return [];
  const items = read.groups.map(group => {
    const words = group.lines.join(' ');
    return { undo: undoable(words) };
  });
  const hidden = read.prose.filter(line => NO_UNDO.test(line)).map(() => ({ undo: false }));
  const steps = [...items, ...hidden];
  // Steps that cannot be read as steps (a paragraph) are read as a step with no undo: the owner is asked.
  return steps.length === 0 && read.prose.length > 0 ? [{ undo: false }] : steps;
};

const sourceOf = (words: string): DecisionSource => {
  if (NEW_MARK.test(words)) return 'new';
  const found = MARK.exec(words)?.[1]?.toLowerCase();
  return found !== undefined && SOURCES.includes(found) ? (found as DecisionSource) : 'new';
};

/**
 * The marks of the `Decisions` rows: a list item is a row (its own lines decide its mark), a paragraph line is a row too, and a
 * row with no recognisable mark is `new` (not traceable to anyone).
 */
const decisionsOf = (markdown: string): readonly DecisionSource[] => {
  const read = specSectionGroups(markdown, 'Decisions');
  if (read === undefined) return [];
  return [
    ...read.groups
      .filter(group => !saysNoDecision(group.text))
      .map(group => (group.lines.some(line => NEW_MARK.test(line)) ? 'new' : sourceOf(group.text))),
    ...read.prose.filter(line => !saysNoDecision(line)).map(sourceOf),
  ];
};

/** A fence line (a code block opener or closer): a code block is words, not a labelled line, so it is never a strict Bound. */
const FENCE_LINE = /^ {0,3}(?:`{3,}|~{3,})/u;
/** One labelled line: `Time: 20 minutes`, `money : none`. The label is case-insensitive; spaces around the colon and the line are fine. */
const LABELLED_LINE = /^[ \t]*(time|money)[ \t]*:[ \t]*(.*?)[ \t]*$/iu;
/** A positive number of minutes or hours (a decimal point, no other form): `20 minutes`, `1.5 hours`, `1 hour`. */
const TIME_VALUE = /^([0-9]+(?:\.[0-9]+)?)[ \t]*(?:minutes?|hours?)$/iu;
/** `none`, or an amount: a number then a three-letter currency code (`5 USD`), or a currency sign then a number (`$5`). */
const MONEY_VALUE = /^(?:none|[0-9]+(?:\.[0-9]+)?[ \t]*[a-z]{3}|[$€£][ \t]*[0-9]+(?:\.[0-9]+)?)$/iu;

/**
 * The `Bound` section is in the STRICT form (`bound-form.ts`): nothing but blank lines and labelled lines, `Time: <number>
 * <minutes|hours>` (required, a positive number) and optionally `Money: <amount>` or `Money: none`, at most one line per label.
 * Everything else is NOT bounded, so the lead is asked: prose, a bullet or bold label, a code block, a second `Time` or `Money`
 * line, a missing `Time`, a zero or a unit that is not minutes or hours. No word around a number is read, so no wording can
 * argue its way into a bound. Label case and spaces around the colon and the line are accepted; nothing else is.
 */
export const boundStatedIn = (markdown: string): boolean => {
  const bound = specSection(markdown, 'Bound');
  if (bound === undefined || (specSectionLines(markdown, 'Bound') ?? []).some(line => FENCE_LINE.test(line)))
    return false;
  const seen = new Set<string>();
  for (const line of bound.split('\n')) {
    if (line.trim() === '') continue;
    const labelled = LABELLED_LINE.exec(line);
    const label = labelled?.[1]?.toLowerCase();
    const value = labelled?.[2] ?? '';
    if (label === undefined || seen.has(label)) return false;
    seen.add(label);
    const time = TIME_VALUE.exec(value);
    if (label === 'time' ? time === null || Number(time[1]) <= 0 : !MONEY_VALUE.test(value)) return false;
  }
  return seen.has('time');
};

/** What the spec says its bound is, as written (blank edges trimmed), or `undefined` when it has no `Bound` section. */
export const specBound = (markdown: string): string | undefined => specSection(markdown, 'Bound');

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
}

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
});
