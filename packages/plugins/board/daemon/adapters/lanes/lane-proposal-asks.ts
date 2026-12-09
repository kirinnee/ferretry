import { createHash } from 'node:crypto';
import type { AsksApiV2, RaiseInput } from '@ferretry/core-asks/contract/v2';
import type { LaneProposalTask } from '../../lib/lanes/lane-proposal-task.ts';
import { boardKeyOf } from '../asks.ts';
import { LANE_ASK_WITHDRAWN } from '../../lib/lanes/lane-set-service.ts';
import type { LaneProposalAsks } from '../../lib/lanes/ports.ts';

/** The same act is the same request id, so a retry is a replay and never a second ask. */
const requestIdOf = (verb: string, ...parts: readonly string[]): string =>
  `board.${verb}.${createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 40)}`;

/**
 * Raises a lane proposal as a daemon `choice` ask for the proposing ferret. The raise key is the proposal's reference,
 * stable per project and version, so raising the same proposal twice is one ask. The Agenda shows it as ONE answer row; the
 * owner's Accept reaches the board through the `apply` it registered (and is read back once from `answers`).
 */
export class AsksLaneProposals implements LaneProposalAsks {
  constructor(private readonly asks: Pick<AsksApiV2, 'raise' | 'find' | 'close'>) {}

  async raise(ferretId: string, reference: string, task: LaneProposalTask): Promise<void> {
    const input: RaiseInput = {
      kind: 'choice',
      title: task.subject,
      why: task.why,
      howToResolve: task.howToResolve,
      ...(task.recommendation === undefined
        ? {}
        : { context: `Recommended: ${task.recommendation.decision}. ${task.recommendation.why}` }),
      options: task.options.map(option => ({ label: option.label, description: option.description })),
      about: { kind: 'ferret', ref: ferretId },
      from: ferretId,
      raisedBy: 'daemon',
    };
    await this.asks.raise(input, {
      requestId: requestIdOf('lanes', reference, JSON.stringify(input)),
      raiseKey: boardKeyOf(reference),
    });
  }

  /**
   * Closes the ask for a proposal that is gone. An ask already closed stays closed. The reason is the close reason: a
   * newer proposal replaced it (`superseded`), or it was withdrawn.
   */
  async withdraw(ferretId: string, reference: string, note: string): Promise<void> {
    const open = await this.asks.find({ key: boardKeyOf(reference), state: ['open'] });
    for (const ask of open.rows) {
      if (ask.from !== undefined && ask.from !== ferretId) continue;
      const reason = note === LANE_ASK_WITHDRAWN.replaced ? 'superseded' : 'withdrawn';
      await this.asks.close(ask.id, { reason }, { requestId: requestIdOf('lanes-close', ask.id, reason) });
    }
  }
}
