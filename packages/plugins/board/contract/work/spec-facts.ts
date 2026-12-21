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
 * - a `Bound` that says "none" in any form (a list, a labelled line, a paragraph) is no bound.
 */
import type { ApprovalInput, Autonomy, DecisionSource, Idea } from './approval.ts';
import { DECISION_SOURCES } from './approval.ts';
import type { RiskTag, WorkKind } from './kinds.ts';
import { specFirstSectionWords, specSection, specSectionGroups } from './spec.ts';

/** A step that says there is no way back: "no undo", "undo: none", "irreversible", "cannot be undone". */
const NO_UNDO =
  /\bno[ -]undo\b|\bundo\s*[:=—–-]?\s*(?:none|n\/a|nothing|no|impossible|not possible)\b|\birreversible\b|\bcannot be (?:undone|reversed)\b|\bcan(?:'|’)?t be (?:undone|reversed)\b/iu;
/** A step that says how to undo it: an `undo` clause, a rollback, a revert or a restore. */
const HAS_UNDO = /\b(?:undo|rollback|roll back|revert|restore)\b/iu;
/** A bound written as "none" is no bound. */
const NO_BOUND = /^(?:none|n\/a|no bound|unbounded|unlimited|tbd)\b/iu;
/** Words that are no limit at all: "until we know", "as needed", "open-ended", "unknown": the stop is left to nobody. */
const VAGUE_BOUND =
  /\buntil\s+(?:we|i|you|they|it|someone|somebody)\s+(?:know|knows|learn|learns|find|finds|understand|understands|figure|figures|decide|decides|are|is|have|has|get|gets)\b|\b(?:as\s+(?:long|much|little)\s+as\s+(?:needed|necessary|required)|as\s+needed|when\s+(?:done|finished)|open[- ]ended|unknown|to\s+be\s+(?:decided|determined|defined)|whatever\s+it\s+takes|no\s+limit)\b/iu;
/** A spelled number: one to nineteen, the tens, a hundred or a thousand, a dozen, a half, a single one, a couple. */
const NUMBER_WORD =
  'one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|dozen|half|single|couple';
/** A quantity: a digit, a spelled number, or money. */
const QUANTITY = new RegExp(`[0-9$€£]|\\b(?:${NUMBER_WORD})\\b`, 'iu');
/** An explicit amount of something countable or timed: "5 minutes", "Fifteen minutes", "twenty-five rounds", "$20". */
const AMOUNT = `(?:[0-9]+(?:[.,][0-9]+)?|(?:${NUMBER_WORD})(?:[ -](?:${NUMBER_WORD}))*)\\s*-?\\s*(?:seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|rounds?|tries|attempts?|steps?|questions?|sources?|files?|pages?|tokens?|dollars?|euros?|usd)\\b|[$€£]\\s*[0-9]`;
/** A limit word then an amount, near each other: "at most 5 minutes", "up to two hours", "no more than 20 files". */
const CAPPED = new RegExp(
  `\\b(?:at\\s+most|up\\s+to|no\\s+more\\s+than|not\\s+more\\s+than|not\\s+(?:over|longer\\s+than)|max(?:imum)?(?:\\s+of)?|within|under|capped\\s+at|limit(?:ed)?\\s+(?:of|to)|(?:a\\s+)?(?:hard\\s+)?(?:cap|limit)\\s+of)\\b[^.;\\n]{0,24}?(?:${AMOUNT})`,
  'iu',
);
const EXPLICIT_AMOUNT = new RegExp(AMOUNT, 'iu');
/** A named stopping event: the bound ends when something concrete happens. */
const STOP_EVENT = /\b(?:until|when|once|after|before|at)\s+(?:the|a|an|this|that|its|their|my|our)\s+\S+/iu;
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

/** A line that starts its own dimension of a bound: a list item or a labelled line (`Time: 20 minutes`, `money - none`). */
const OWN_DIMENSION = /^\s*(?:[-*+]|[0-9]{1,9}[.)])\s+|^\s*[*_`]*[A-Za-z][A-Za-z ]{0,24}[*_`]*[:=]/u;
/** A line that carries on what came before even as an item: "or longer if needed", "then run as long as needed". */
const CONTINUES =
  /^\s*(?:(?:[-*+]|[0-9]{1,9}[.)])\s+)?[*_`]*(?:or|then|and|but|otherwise|else|unless|except|however|though|although)\b/iu;

/** One line of a bound with its list marker and its emphasis taken off. */
const bare = (line: string): string =>
  line
    .replace(/^\s*(?:[-*+]|[0-9]{1,9}[.)])\s+/u, '')
    .replace(/[*_`]/gu, '')
    .trim();

/** One line of a bound with its list marker, its emphasis and a leading label (`time:`, `money -`) taken off. */
const boundValue = (line: string): string => bare(line).replace(/^[A-Za-z][A-Za-z ]{0,24}[:=]\s*/u, '');

/**
 * The dimensions of a bound, read from the WHOLE section: a list item or a labelled line starts its own dimension (`Time`,
 * `Money`), and every other line (a wrapped line, a new paragraph, a "then ..." or "or ..." line) carries on the dimension
 * before it. So where a line breaks never changes what the words say.
 */
const dimensionsOf = (bound: string): readonly string[] => {
  const found: string[] = [];
  for (const line of bound.split('\n')) {
    if (line.trim() === '') continue;
    if (found.length === 0 || (OWN_DIMENSION.test(line) && !CONTINUES.test(line))) found.push(boundValue(line));
    else found[found.length - 1] += ` ${bare(line)}`;
  }
  return found;
};

/** A cap said the other way round: "do not exceed", "never go over", "no more than": it IS a cap, so it is read as "at most". */
const CAP_BY_DENIAL =
  /\b(?:(?:do(?:es)?|must|should|shall|will|can)(?:\s+not|n(?:'|’)t)|never|not)\s+(?:exceed|go\s+(?:over|past|beyond)|run\s+(?:over|past|longer\s+than)|spend\s+more\s+than|more\s+than|over|longer\s+than)\b|\bno\s+(?:more|longer|later)\s+than\b/giu;
/** A word that takes a stated amount back: "cannot finish within 5 minutes", "we won't stop at 20 files", "without a limit". */
const NEGATION =
  /\b(?:cannot|can\s+not|can(?:'|’)?t|could\s+not|couldn(?:'|’)?t|won(?:'|’)?t|will\s+not|do\s+not|don(?:'|’)?t|does\s+not|doesn(?:'|’)?t|did\s+not|didn(?:'|’)?t|is\s+not|isn(?:'|’)?t|are\s+not|aren(?:'|’)?t|not|never|unable\s+to|without)\b/iu;
/** A word that makes an amount a guess rather than a cap: "maybe 5 minutes", "may be extended", "unless it runs on". */
const PROVISIONAL =
  /\b(?:might|may|maybe|perhaps|possibly|probably|tentatively|provisionally|ideally|unless|extend(?:ed|s|ing)?|if\s+(?:needed|necessary|possible)|or\s+longer|longer\s+if|keep\s+going|(?:then\s+)?(?:continue|carry\s+on|run\s+on|go\s+on)\s+(?:until|as|if|beyond))\b/iu;
/** The stated amount and the other stop are both firm only when the words say the SOONER one wins. */
const WHICHEVER_FIRST = /\bwhichever\s+(?:\w+\s+)?(?:first|sooner|earlier)\b/iu;

/**
 * One sentence of a bound, read for what it commits to. A stated amount stops the work only when nothing in the sentence takes
 * it back (a negation, a guess, an open-ended alternative with no sooner-wins word); anything ambiguous is NO limit, so the
 * lead is asked.
 */
interface Clause {
  /** The sentence is a real limit. */
  readonly real: boolean;
  /** The sentence leaves the stop open: vague words, a negation or a guess. */
  readonly loose: boolean;
}
const clauseOf = (sentence: string): Clause => {
  const text = sentence.replace(CAP_BY_DENIAL, 'at most');
  const vague = VAGUE_BOUND.test(text);
  const loose = vague || NEGATION.test(text) || PROVISIONAL.test(text);
  const firm = !NEGATION.test(text) && !PROVISIONAL.test(text);
  const capped =
    CAPPED.test(text) || (WHICHEVER_FIRST.test(text) && (EXPLICIT_AMOUNT.test(text) || QUANTITY.test(text)));
  const real =
    text.trim() !== '' &&
    !NO_BOUND.test(text.trim()) &&
    firm &&
    (capped || (!vague && (EXPLICIT_AMOUNT.test(text) || QUANTITY.test(text) || STOP_EVENT.test(text))));
  return { real, loose };
};

/**
 * One dimension of the bound (read over the WHOLE section, line breaks aside) is a real limit: a time, a count, a cost or a named stopping event, and not "none" or "until we know". Every
 * sentence that leaves the stop open must itself carry the cap ("Fifteen minutes or until we know, whichever comes first"): a cap
 * in one sentence does not bound a later "then run as long as needed", and a cap that is denied ("we cannot finish within 5 minutes")
 * or guessed bounds nothing.
 */
const isRealLimit = (value: string): boolean => {
  const clauses = value
    .split(/[;\n]+|[.!?]+(?=\s|$)/u)
    .map(clauseOf)
    .filter(clause => clause.real || clause.loose);
  return clauses.some(clause => clause.real) && clauses.every(clause => !clause.loose || clause.real);
};

/**
 * The `Bound` section says a bound: at least one of its lines, read without list marker or label, is words that are not
 * "none". A list of "None" is no bound; a list with one real limit is bounded.
 */
export const boundStatedIn = (markdown: string): boolean => {
  const bound = specSection(markdown, 'Bound');
  return bound !== undefined && dimensionsOf(bound).some(isRealLimit);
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
