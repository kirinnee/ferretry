/**
 * CLASSIFY (work-model.md): what a finding is worth, from its evidence alone.
 *  - `need`: it shows a concrete failure (`test`, `input`, `goal` or `rule` evidence) and blocks the card.
 *  - `verify`: code-reading only. A verifier tries to turn it into a test or an input within its bound; if it cannot, it is a note.
 *  - `note`: listed, never blocks.
 * A SMALL note: a finding the reviewer weighed `low` is a note whatever its evidence, so no verifier is started for it, it opens no round
 * and it is never a need (the owner: "DONT nit on the reviews ok? only fix things that are truly broken, or have high impact"). Two
 * things the program does not take on the reviewer's word: `goal` evidence (a goal of the plan is missed, at any weight) and the
 * lenses `security` and `data` (a lost record or a leaked secret called "low" is tried out and counts as before).
 * There is NO agreement rule: one reviewer's need is enough. C64 found 0 of 247 blocks resting only on two reviewers
 * agreeing, and lone findings with the other reviewer READY were real 15 of 15, so requiring two would have dropped real bugs.
 * OUTSIDE THE DIFF counts only when the finding shows how this change reaches it (`reachPath`): 29 of 30 such findings
 * in the data were real, but a bare "this other file looks wrong" is not the PR's problem.
 */
import { type Evidence, type Finding, type Lens, PROOF_KINDS } from './finding.ts';

export type FindingClass = 'need' | 'note' | 'verify';

/** The class and the one-line reason, so a note can say why it did not block. */
export interface Classification {
  readonly class: FindingClass;
  readonly reason: string;
}

const hasDetail = (evidence: Evidence): boolean => evidence.detail.trim().length > 0;

/** Evidence that shows a concrete failure. */
export const proofOf = (finding: Pick<Finding, 'evidence'>): readonly Evidence[] =>
  finding.evidence.filter(e => PROOF_KINDS.includes(e.kind) && hasDetail(e));

/** The words a small note carries as its reason: the page and `fy round show` list them under this weight. */
const SMALL_REASON = 'small: written down, does not block';

/** The lenses where "low" is not taken as written: the finding is tried out and counts when proved, as before. */
const UNTRUSTED_LOW_LENSES: readonly Lens[] = ['security', 'data'];

const hasReachPath = (finding: Finding): boolean => (finding.reachPath ?? '').trim().length > 0;

/**
 * Classifies one finding and says why. Total: every finding gets exactly one class. `wasNeed`: the issue was a need in an earlier
 * round, so "low" is no longer taken as written (a severity is not lowered silently; a ruling does that): it is judged as before.
 */
export const classifyWithReason = (finding: Finding, wasNeed = false): Classification => {
  const proof = proofOf(finding);
  const reading = finding.evidence.some(e => e.kind === 'code-reading' && hasDetail(e));
  if (finding.outsideDiff && !hasReachPath(finding)) {
    return {
      class: 'note',
      reason: 'outside the diff with no reach path: it does not show how this change reaches it',
    };
  }
  if (
    !wasNeed &&
    finding.severity === 'low' &&
    !UNTRUSTED_LOW_LENSES.includes(finding.lens) &&
    !proof.some(e => e.kind === 'goal')
  ) {
    return { class: 'note', reason: SMALL_REASON };
  }
  if (proof.length > 0) {
    return { class: 'need', reason: `shows a concrete failure (${proof.map(e => e.kind).join(', ')})` };
  }
  if (reading)
    return { class: 'verify', reason: 'code reading only: a verifier tries to turn it into a test or an input' };
  return { class: 'note', reason: 'no evidence' };
};

export const classify = (finding: Finding): FindingClass => classifyWithReason(finding).class;

/** True for a finding that is a note only because it is small (the reviewer weighed it low): the ones the pass and the page count. */
export const isSmallNote = (finding: Finding): boolean => {
  const { class: cls, reason } = classifyWithReason(finding);
  return cls === 'note' && reason === SMALL_REASON;
};

/**
 * The small notes a whole run leaves unfixed: those of EVERY round, the same issue once (the latest wording), and none whose issue was a
 * need in any round (that one was, or is being, fixed). Oldest round first.
 */
export const smallNotesOf = (
  rounds: readonly { readonly notes: readonly Finding[]; readonly needs: readonly Finding[] }[],
): readonly Finding[] => {
  const blocking = new Set(rounds.flatMap(round => round.needs.map(need => need.issue)));
  const byIssue = new Map<string, Finding>();
  for (const note of rounds.flatMap(round => round.notes.filter(isSmallNote))) {
    if (!blocking.has(note.issue)) byIssue.set(note.issue, note);
  }
  return [...byIssue.values()];
};
