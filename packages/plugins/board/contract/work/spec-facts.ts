/**
 * THE FACTS A SPEC STATES (`work-model.md` "Spec", wiring E3'): what approval and the phase moves read from the spec text,
 * and from nothing a caller hands in.
 *
 * `approvalInputOf` is the one place the approval input is DERIVED from the parsed spec (act steps and their undo, the stated
 * bound, the `Decisions` marks) so a writer cannot claim "no new decision" or "every step has an undo" (reviewer items A4, A5).
 * Every reader goes through `specSection` / `specSectionList`, so none can disagree with the validator about a heading.
 * A fact that cannot be read is read in the direction that asks the owner (an unmarked decision is `new`; a step is
 * `no undo` when any line of `Steps` says so).
 */
import type { ApprovalInput, Autonomy, DecisionSource, Idea } from './approval.ts';
import { DECISION_SOURCES } from './approval.ts';
import type { RiskTag, WorkKind } from './kinds.ts';
import { specSection, specSectionList } from './spec.ts';

const NO_UNDO = /\bno[ -]undo\b/iu;
/** A bound written as "none" is no bound. */
const NO_BOUND = /^(?:none|n\/a|no bound|unbounded|unlimited|tbd)\b/iu;
const SOURCES: readonly string[] = DECISION_SOURCES;
const MARK = /(?:^|[\s[(:—–-])(owner|lead|rule|new)[\])\s.,;]*$/iu;

/** The acts steps of an `act` spec: one per top-level item, plus one `no undo` per detail or prose line that says so. */
const stepsOf = (markdown: string): ApprovalInput['steps'] => {
  const list = specSectionList(markdown, 'Steps');
  if (list === undefined) return [];
  const items = list.items.filter(item => item.top).map(item => ({ undo: !NO_UNDO.test(item.text) }));
  const hidden = [...list.details, ...list.prose, ...list.items.filter(item => !item.top).map(item => item.text)]
    .filter(line => NO_UNDO.test(line))
    .map(() => ({ undo: false }));
  return [...items, ...hidden];
};

/** The marks of the `Decisions` rows: a row with no recognisable mark is `new` (not traceable to anyone). */
const decisionsOf = (markdown: string): readonly DecisionSource[] =>
  (specSectionList(markdown, 'Decisions')?.items ?? [])
    .filter(item => item.top)
    .map(item => {
      const found = MARK.exec(item.text)?.[1]?.toLowerCase();
      return found !== undefined && SOURCES.includes(found) ? (found as DecisionSource) : 'new';
    });

/** The `Bound` section says a bound (any words that are not "none"). */
const boundStatedIn = (markdown: string): boolean => {
  const bound = specSection(markdown, 'Bound');
  return bound !== undefined && bound !== '' && !NO_BOUND.test(bound);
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

/** The spec's intent: its first section's words, the text the owner is asked about when the spec is long. */
export const specIntent = (markdown: string, maxChars = 600): string => {
  const first = /^ {0,3}##[ \t]+(.+?)[ \t]*$/mu.exec(markdown);
  if (first?.[1] === undefined) return '';
  const words = specSection(markdown, first[1].replace(/[ \t]+#+$/u, '').trim()) ?? '';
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
});
