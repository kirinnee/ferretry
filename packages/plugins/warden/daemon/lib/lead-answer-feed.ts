import { answerCursor, isOwner, type AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { LEAVE_HERE, proposalOfKey, type MoveProposal } from './move-proposal.ts';

/** Stored when the feed was empty on first boot: every row that appears later is new. */
const FEED_SEEDED_EMPTY = 'seeded-empty';

/**
 * Read the durable, committed answer feed, never the pre-commit apply callback. One bounded page per drain.
 *
 * THE FIRST RUN CONSUMES NOTHING: with no cursor stored the feed is read to its tail and the cursor is parked there, so a
 * machine that already holds hundreds of old owner rejections reports none of them. Only a No committed after that is told.
 */
export async function recordCommittedDeclines(
  asks: Pick<AsksApiV2, 'answers'>,
  cursor: { read(): Promise<string | undefined>; write(cursor: string): Promise<void> },
  declined: (proposal: MoveProposal) => Promise<boolean>,
): Promise<void> {
  const stored = await cursor.read();
  if (stored === undefined) {
    let page = await asks.answers({});
    let last = page.rows.at(-1);
    while (page.next !== null) {
      page = await asks.answers({}, page.next);
      last = page.rows.at(-1) ?? last;
    }
    await cursor.write(last === undefined ? FEED_SEEDED_EMPTY : answerCursor(last));
    return;
  }
  const page = await asks.answers({}, stored === FEED_SEEDED_EMPTY ? undefined : stored);
  for (const answer of page.rows) {
    const proposal = proposalOfKey(answer.raiseKey);
    // A No is the plain Reject, or "Leave it here" on the card with the logins in it.
    const no =
      answer.answer.effect === 'reject' ||
      (answer.answer.effect === 'choose' && answer.answer.choice === LEAVE_HERE);
    if (proposal !== undefined && isOwner(answer.by) && no) {
      // A failed outbox write must not consume this answer. Replay has the same incident and send id.
      if (!(await declined(proposal))) return;
    }
    await cursor.write(answerCursor(answer));
  }
}
