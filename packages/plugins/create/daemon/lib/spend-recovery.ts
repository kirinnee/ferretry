import type { AskFull, AskId, RaiseInput } from '@ferretry/core-asks/contract/v2';
import type { SpendDecision } from '../../contract/index.ts';
import { askKey, askRequestId, type Approval, type SpendAsks } from './spend.ts';

/** The standing "cancel" task of one decision: named by the decision, so a retry finds the same one. */
export const recoveryEntry = (record: SpendDecision): string => `${record.entry}-r${record.attempt}-cancel`;

/** A missing raise receipt is reconciled by key: the ask the key made is the one, never a second. */
export async function bindRecovery(
  asks: SpendAsks,
  record: SpendDecision,
  remember: (record: SpendDecision) => Promise<void>,
): Promise<SpendDecision> {
  if (record.recovery?.ask !== undefined) return record;
  const [row] = (
    await asks.find({ key: askKey(recoveryEntry(record)), state: ['open', 'answered', 'dismissed', 'archived'] })
  ).rows;
  const bound = { ...record, recovery: row === undefined ? undefined : { ask: row.id } };
  await remember(bound);
  return bound;
}

/** `unavailable` is a failed read; it never authorizes renewal or spending. */
export async function readApproval(asks: SpendAsks, ref: AskId): Promise<AskFull | undefined | 'unavailable'> {
  try {
    return await asks.show(ref);
  } catch {
    return 'unavailable';
  }
}

/** A standing recovery task has no approval action. Done or dismissed cancels; absence also cancels conservatively. */
export async function recoveryState(
  asks: SpendAsks,
  record: SpendDecision,
): Promise<'open' | 'cancelled' | 'unavailable' | 'unbound' | 'cleared'> {
  const ref = record.recovery?.ask;
  if (ref === undefined) return 'unbound';
  const item = await readApproval(asks, ref);
  if (item === 'unavailable') return item;
  // Only Create's own retirement (closed as `superseded`, even once archived) clears the task; a dismissal or done by anyone else is a cancel.
  if ((item?.state === 'dismissed' || item?.state === 'archived') && item.closeReason === 'superseded')
    return 'cleared';
  return item?.state === 'open' ? 'open' : 'cancelled';
}

/** A cancellation is an owner decision too: its answer carries the durable order, else a barrier is conservative. */
export async function recoveryAnswer(
  asks: SpendAsks,
  record: SpendDecision,
): Promise<Pick<SpendDecision, 'answeredAt' | 'answerSequence'>> {
  const ref = record.recovery!.ask!;
  const [answer] = (await asks.answers({ ask: ref })).rows;
  return answer === undefined
    ? { answerSequence: await asks.ownerAnswerBarrier() }
    : { answeredAt: answer.at, answerSequence: answer.sequence };
}

/** Journal first; the key makes a retry raise the same task. */
export async function showRecovery(
  asks: SpendAsks,
  base: RaiseInput,
  record: SpendDecision,
  remember: (record: SpendDecision) => Promise<void>,
): Promise<Approval> {
  let ref = record.recovery?.ask;
  if (ref === undefined) {
    const original = record.ask ?? record.predecessor!;
    await remember({ ...record, recovery: {} });
    const entry = recoveryEntry(record);
    ref = await asks.raise(
      {
        ...base,
        kind: 'task',
        title: 'A paid call is blocked',
        why: `Nothing was spent. Mark this done to cancel the call.\n- Its first approval, \`^${original}\`, could not be checked.`,
        context: [
          'Nothing was sent or reserved.',
          'This item cannot approve spending.',
          ...(base.context === undefined ? [] : ['', base.context]),
        ].join('\n'),
        howToResolve: 'Mark this recovery ask done to cancel this exact paid call. It cannot approve spending.',
      },
      { requestId: askRequestId(entry), raiseKey: askKey(entry), mode: 'standing' },
    );
    await remember({ ...record, recovery: { ask: ref } });
  } else await asks.askedAgain?.(ref).catch(() => false);
  return {
    kind: 'unavailable',
    sentence: `could not check the owner’s approval; nothing was sent or reserved. The owner can cancel with fy ask answer ^${ref} --done. Or retry the same request`,
  };
}
