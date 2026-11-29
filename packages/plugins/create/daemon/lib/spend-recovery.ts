import {
  AskOwnerActionError,
  EntryIdSchema,
  type AskDraft,
  type AskRef,
  type AskId,
  type AskSummary,
} from '@ferretry/core-asks/contract';
import type { SpendDecision } from '../../contract/index.ts';
import type { Approval, SpendAsks } from './spend.ts';

const recoveryEntry = (record: SpendDecision) => EntryIdSchema.parse(`${record.entry}-r${record.attempt}-cancel`);

/** A missing raise receipt is UNKNOWN. Reconcile the entry before raising again or accepting an approval. */
export async function bindRecovery(
  asks: SpendAsks,
  draft: AskDraft,
  record: SpendDecision,
  remember: (record: SpendDecision) => Promise<void>,
): Promise<SpendDecision> {
  if (record.recovery?.ask !== undefined && record.recovery.interrupted !== true) return record;
  const boards = await asks.snapshots({ complete: true });
  if (boards.some(board => board.parseErrors !== 0)) throw new Error('the recovery boards could not be fully read');
  const sourceRef = `standing:${draft.source}:${recoveryEntry(record)}`;
  // A closed task wins over an open duplicate left by an older interrupted recovery implementation.
  const matches = boards.flatMap(board =>
    [...board.resolved, ...board.items]
      .filter(item => item.sourceRef === sourceRef)
      .map(item => ({ ref: { ferret: board.sessionId, id: item.id as AskId }, closed: 'resolvedBy' in item })),
  );
  const ref = (matches.find(item => item.closed) ?? matches[0])?.ref;
  const bound = { ...record, recovery: ref === undefined ? undefined : { ask: ref } };
  await remember(bound);
  return bound;
}

/** Undefined means confirmed absence; unavailable reads never authorize renewal or spending. */
export async function readApproval(asks: SpendAsks, ref: AskRef): Promise<AskSummary | undefined | 'unavailable'> {
  try {
    const item = await asks.get(ref);
    if (item !== undefined) return item;
    const boards = await asks.snapshots({ ferret: ref.ferret });
    const board = boards.find(candidate => candidate.sessionId === ref.ferret);
    return board !== undefined &&
      board.parseErrors === 0 &&
      ![...board.items, ...board.resolved].some(candidate => candidate.id === ref.id)
      ? undefined
      : 'unavailable';
  } catch (error) {
    return error instanceof AskOwnerActionError && error.code === 'owner-removed' ? undefined : 'unavailable';
  }
}

/** A standing recovery task has no approval action. Closing it cancels; absence also cancels conservatively. */
export async function recoveryState(
  asks: SpendAsks,
  record: SpendDecision,
): Promise<'open' | 'cancelled' | 'unavailable' | 'unbound' | 'cleared'> {
  const ref = record.recovery?.ask;
  if (ref === undefined) return 'unbound';
  const item = await readApproval(asks, ref);
  if (item !== 'unavailable' && item?.closedAs === 'superseded') return 'cleared';
  return item === 'unavailable' ? item : item?.state === 'open' ? 'open' : 'cancelled';
}

/** A task cancellation is an owner decision too. Its board snapshot retains the actual resolution time and order. */
export async function recoveryAnswer(
  asks: SpendAsks,
  record: SpendDecision,
): Promise<Pick<SpendDecision, 'answeredAt' | 'answerSequence'>> {
  const ref = record.recovery!.ask!;
  const boards = await asks.snapshots({ ferret: ref.ferret, complete: true }).catch(error => {
    if (error instanceof AskOwnerActionError && error.code === 'owner-removed') return [];
    throw error;
  });
  const board = boards.find(candidate => candidate.sessionId === ref.ferret);
  const resolved = board?.parseErrors === 0 ? board.resolved.find(item => item.id === ref.id) : undefined;
  return resolved === undefined
    ? asks.ownerAnswerBarrier === undefined
      ? {}
      : { answerSequence: await asks.ownerAnswerBarrier() }
    : {
        answeredAt: resolved.resolvedAt,
        ...(resolved.answerSequence === undefined ? {} : { answerSequence: resolved.answerSequence }),
      };
}

/** Journal first; a lost receipt is reconciled from complete boards on the next retry. */
export async function showRecovery(
  asks: SpendAsks,
  draft: AskDraft,
  record: SpendDecision,
  remember: (record: SpendDecision) => Promise<void>,
): Promise<Approval> {
  let ref = record.recovery?.ask;
  if (ref === undefined) {
    const original = record.ask ?? record.predecessor!;
    await remember({ ...record, recovery: {} });
    ref = await asks.standing({
      ...draft,
      kind: 'task',
      entry: recoveryEntry(record),
      subject: 'Paid call blocked — mark done to cancel',
      why: `The paid call for ${record.ferret} is blocked because its original approval (${original.ferret}/${original.id}) could not be checked. Nothing was sent or reserved.`,
      howToResolve: 'Mark this recovery ask done to cancel this exact paid call. It cannot approve spending.',
      blocking: true,
    });
    await remember({
      ...record,
      recovery: { ask: ref },
    });
  }
  return {
    kind: 'unavailable',
    sentence: `could not check the owner’s approval; nothing was sent or reserved. The owner can cancel with fy ask answer ${ref.ferret}/${ref.id} --done. Or retry the same request`,
  };
}
