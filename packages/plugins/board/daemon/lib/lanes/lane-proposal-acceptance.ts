/**
 * Turns the owner's Accept on a lane-proposal ask into a confirmed lane set. It is handed every answer Asks reports
 * (`asks.answered`, read through the Asks port) and acts on exactly one: an answer of "Accept" to an ask the lane
 * producer raised whose entry names a project and version. Asks only ever records the OWNER's answers (at the machine
 * or from a paired device), so a ferret's proposal waits for the owner and never for another ferret.
 * Total, as every answer observer is: a store that fails leaves the set a proposal and says so (`false`), so the
 * caller does not count the answer as applied; the owner can also confirm it again from the Board.
 */
import { type ApplyingAnswer, isOwner } from '@ferretry/core-asks/contract/v2';
import { parseLaneProposalReference } from '../../../contract/index.ts';
import { acceptedProposal, LANE_PROPOSAL_SOURCE, type LaneProposalAnswer } from './lane-proposal-task.ts';
import type { LaneSetService } from './lane-set-service.ts';

/** What the board makes of an answer to a lane proposal: applied, or why not and whether trying again can help. */
export type LaneProposalOutcome = 'applied' | { readonly refused: string; readonly kind: 'transient' | 'final' };

export class LaneProposalAcceptance {
  /** The answers already applied, so a replayed answer writes nothing twice. */
  private readonly applied = new Set<string>();

  constructor(private readonly lanes: Pick<LaneSetService, 'acceptProposal'>) {}

  /**
   * The answer to a lane proposal's ask (a daemon ask whose key names the project and version), once per answer id. Only the
   * owner accepts a lane change: a lead may answer its sub-ferret's ask, but never as the owner. A failed write is transient
   * (the answers feed counts the tries), never lost.
   */
  async applyAnswer(entry: string, answer: ApplyingAnswer): Promise<LaneProposalOutcome> {
    if (parseLaneProposalReference(entry) === undefined)
      return { refused: 'that question is not a task’s gate, so nothing was moved', kind: 'final' };
    if (!isOwner(answer.by)) return { refused: 'only the owner accepts a lane change', kind: 'final' };
    if (this.applied.has(answer.answerId)) return 'applied';
    const written = await this.answered({
      source: LANE_PROPOSAL_SOURCE,
      entry,
      effect: answer.answer.effect,
      choice: answer.answer.choice,
    });
    if (!written) return { refused: 'the lanes could not be written, so nothing was moved', kind: 'transient' };
    this.applied.add(answer.answerId);
    return 'applied';
  }

  /** Whether the answer is handled: not an Accept, a version that has moved on, or the set confirmed. `false`: the write failed. */
  async answered(answer: LaneProposalAnswer): Promise<boolean> {
    const accepted = acceptedProposal(answer);
    if (accepted === undefined) return true;
    try {
      await this.lanes.acceptProposal(accepted.projectId, accepted.version);
      return true;
    } catch {
      return false;
    }
  }
}
