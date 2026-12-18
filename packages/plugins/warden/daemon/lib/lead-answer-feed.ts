import { answerCursor, isOwner, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { proposalOfKey, type MoveProposal } from './move-proposal.ts';

/** Read the durable, committed answer feed, never the pre-commit apply callback. One bounded page per drain. */
export async function recordCommittedDeclines(
  asks: Pick<AsksApiV2, 'answers'>,
  cursor: { read(): Promise<string | undefined>; write(cursor: string): Promise<void> },
  declined: (proposal: MoveProposal) => Promise<boolean>,
): Promise<void> {
  const page = await asks.answers({}, await cursor.read());
  for (const answer of page.rows) {
    const proposal = proposalOfKey(answer.raiseKey);
    if (proposal !== undefined && isOwner(answer.by) && answer.answer.effect === 'reject') {
      // A failed outbox write must not consume this answer. Replay has the same incident and send id.
      if (!(await declined(proposal))) return;
    }
    await cursor.write(answerCursor(answer));
  }
}
