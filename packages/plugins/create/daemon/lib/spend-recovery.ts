import {
  AskOwnerActionError,
  EntryIdSchema,
  type AskDraft,
  type AskRef,
  type AskSummary,
} from '@ferretry/core-asks/contract';
import type { SpendDecision } from '../../contract/index.ts';
import type { Approval, SpendAsks } from './spend.ts';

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

/** Journal first. An interrupted raise must offer cancellation again, never lose a possible earlier dismissal. */
export async function showRecovery(
  asks: SpendAsks,
  draft: AskDraft,
  record: SpendDecision,
  remember: (record: SpendDecision) => Promise<void>,
): Promise<Approval> {
  let ref = record.recovery?.ask;
  const interrupted = record.recovery !== undefined && (ref === undefined || record.recovery.interrupted === true);
  if (ref === undefined) {
    const original = record.ask ?? record.predecessor!;
    await remember({ ...record, recovery: {} });
    ref = await asks.standing({
      ...draft,
      kind: 'task',
      entry: EntryIdSchema.parse(`${record.entry}-r${record.attempt}-cancel`),
      subject: 'Paid call blocked — mark done to cancel',
      why: `The paid call for ${record.ferret} is blocked because its original approval (${original.ferret}/${original.id}) could not be checked. Nothing was sent or reserved.`,
      howToResolve: 'Mark this recovery ask done to cancel this exact paid call. It cannot approve spending.',
      blocking: true,
    });
    await remember({
      ...record,
      recovery: { ask: ref, ...(interrupted ? { interrupted: true } : {}) },
    });
  }
  return {
    kind: 'unavailable',
    sentence: `could not check the owner’s approval; nothing was sent or reserved. The owner can cancel with fy ask answer ${ref.ferret}/${ref.id} --done. ${interrupted ? 'Recovery was interrupted, so cancel this call and change the request to ask afresh' : 'Or retry the same request'}`,
  };
}
