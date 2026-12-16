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

const hasReachPath = (finding: Finding): boolean => (finding.reachPath ?? '').trim().length > 0;

/** Classifies one finding and says why. Total: every finding gets exactly one class. */
export const classifyWithReason = (finding: Finding): Classification => {
  const proof = proofOf(finding);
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
  if (reading)
    return { class: 'verify', reason: 'code reading only: a verifier tries to turn it into a test or an input' };
  return { class: 'note', reason: 'no evidence' };
};

export const classify = (finding: Finding): FindingClass => classifyWithReason(finding).class;
