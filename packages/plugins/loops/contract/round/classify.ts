/**
 * CLASSIFY (work-model.md): what a finding is worth, from its evidence alone.
 *  - `need`: it shows a concrete failure (`test`, `input`, `goal` or `rule` evidence) and blocks the card.
 *  - `verify`: code-reading only. A verifier tries to turn it into a test or an input within its bound; if it cannot, it is a note.
 *  - `note`: listed, never blocks.
 * There is NO agreement rule: one reviewer's need is enough. C64 found 0 of 247 blocks resting only on two reviewers
 * agreeing, and lone findings with the other reviewer READY were real 15 of 15, so requiring two would have dropped real bugs.
 * OUTSIDE THE DIFF counts only when the finding shows how this change reaches it (`reachPath`): 29 of 30 such findings
 * in the data were real, but a bare "this other file looks wrong" is not the PR's problem.
 */
import { type Evidence, type Finding, PROOF_KINDS } from './finding.ts';
import type { FaultKind, ReadOnlyChoice } from '../rounds-settings.ts';

export type FindingClass = 'need' | 'note' | 'verify';

/** The class and the one-line reason, so a note can say why it did not block. */
/** The two settings this rule reads (`rounds.count`, `rounds.readOnly`): which proof makes a problem count, and what code-reading alone is worth. */
export interface ClassifyRules {
  readonly count: Readonly<Record<FaultKind, boolean>>;
  readonly readOnly: ReadOnlyChoice;
}

export interface Classification {
  readonly class: FindingClass;
  readonly reason: string;
}

const hasDetail = (evidence: Evidence): boolean => evidence.detail.trim().length > 0;

/** Evidence that shows a concrete failure. */
export const proofOf = (finding: Pick<Finding, 'evidence'>): readonly Evidence[] =>
  finding.evidence.filter(e => PROOF_KINDS.includes(e.kind) && hasDetail(e));

/** The proof of a kind this project counts (`rounds.count`): what makes a finding a need. A ruling or a verifier still reads ALL proof. */
export const countedProofOf = (
  finding: Pick<Finding, 'evidence'>,
  rules: Pick<ClassifyRules, 'count'>,
): readonly Evidence[] => proofOf(finding).filter(e => rules.count[e.kind as FaultKind]);

const hasReachPath = (finding: Finding): boolean => (finding.reachPath ?? '').trim().length > 0;

/** Classifies one finding and says why. Total: every finding gets exactly one class. */
export const classifyWithReason = (finding: Finding, rules: ClassifyRules): Classification => {
  const proof = countedProofOf(finding, rules);
  const reading = finding.evidence.some(e => e.kind === 'code-reading' && hasDetail(e));
  if (finding.outsideDiff && !hasReachPath(finding)) {
    return {
      class: 'note',
      reason: 'outside the diff with no reach path: it does not show how this change reaches it',
    };
  }
  if (proof.length > 0) {
    return { class: 'need', reason: `shows a concrete failure (${proof.map(e => e.kind).join(', ')})` };
  }
  if (reading && rules.readOnly === 'count')
    return { class: 'need', reason: 'read in the code: this project counts that as a problem' };
  if (reading && rules.readOnly === 'try')
    return { class: 'verify', reason: 'code reading only: a verifier tries to turn it into a test or an input' };
  if (reading) return { class: 'note', reason: 'code reading only: this project lists it and never blocks on it' };
  return { class: 'note', reason: 'no evidence' };
};

export const classify = (finding: Finding, rules: ClassifyRules): FindingClass =>
  classifyWithReason(finding, rules).class;
