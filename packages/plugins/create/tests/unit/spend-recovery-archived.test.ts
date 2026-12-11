import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { bindRecovery, recoveryEntry, recoveryState } from '../../daemon/lib/spend-recovery.ts';
import { askKey, askRequestId } from '../../daemon/lib/spend.ts';

/**
 * R1 M3: the owner's cancel of a paid call outlives the 7 days after which Asks archives a closed ask. An archived recovery
 * ask must still be found by key (else the recovery obligation is dropped) and must keep reading as what closed it.
 */
const record = { entry: 'create.spend.1', attempt: 1, ferret: 'f1' } as never;

const world = async () => {
  const store = new StubAsksV2Store();
  const create = store.view('create');
  const ref = await create.raise(
    { kind: 'task', title: 'Paid call blocked', why: 'because', raisedBy: 'daemon' },
    { requestId: askRequestId(recoveryEntry(record)), raiseKey: askKey(recoveryEntry(record)), mode: 'standing' },
  );
  const archive = (): void => {
    (store.asks.get(ref)!.full as { state: string }).state = 'archived';
  };
  return { store, create, ref, archive };
};

describe('an archived recovery ask', () => {
  test('is still found by its key when the raise receipt was lost: the cancel is not dropped', async () => {
    const { create, ref, archive } = await world();
    await create.close(ref, { reason: 'dismissed' }, { requestId: 'cancel-1' });
    archive();
    const remembered: unknown[] = [];
    const bound = await bindRecovery(create, record, async next => void remembered.push(next));
    expect(bound.recovery).toEqual({ ask: ref });
    expect(remembered).toHaveLength(1);
  });

  test('closed by Create as superseded and then archived reads as cleared, not as a cancel', async () => {
    const { create, ref, archive } = await world();
    await create.close(ref, { reason: 'superseded' }, { requestId: 'sup-1' });
    expect(await recoveryState(create, { ...(record as object), recovery: { ask: ref } } as never)).toBe('cleared');
    archive();
    expect(await recoveryState(create, { ...(record as object), recovery: { ask: ref } } as never)).toBe('cleared');
  });

  test('closed by the owner (dismissed) and then archived still reads as cancelled', async () => {
    const { create, ref, archive } = await world();
    await create.close(ref, { reason: 'dismissed' }, { requestId: 'cancel-2' });
    archive();
    expect(await recoveryState(create, { ...(record as object), recovery: { ask: ref } } as never)).toBe('cancelled');
  });
});
