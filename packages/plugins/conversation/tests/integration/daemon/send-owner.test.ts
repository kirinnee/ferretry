import { expect, test } from 'bun:test';
import { MemoryStateFolder, fixedClock } from '@ferretry/kernel/testing';
import type { SendRecord } from '../../../daemon/seams/ledger-types.ts';
import { SENDS_STATE } from '../../../contract/index.ts';
import { StateSendLedger } from '../../../daemon/delivery/adapters/state-send-ledger.ts';
import type { SessionId } from '../../../daemon/seams/ferret-id.ts';

const ferret = 'invented-ferret' as SessionId;
const record = (owner?: SendRecord['owner']): SendRecord => ({
  sendId: 'invented-send',
  acceptedAt: '2026-12-20T00:00:00.000Z',
  acceptedTurn: 0,
  path: 'direct',
  message: 'Invented words.',
  fate: 'accepted',
  ...(owner === undefined ? {} : { owner }),
});
const world = () => {
  const folder = new MemoryStateFolder();
  const state = folder.port([SENDS_STATE]);
  return { state, ledger: new StateSendLedger(state, fixedClock()) };
};

test('a Tail owner can move only to Mailbox, and stale tracking patches cannot restore or erase it after restart', async () => {
  const w = world();
  await w.ledger.accept(ferret, record('tail'));
  expect((await w.ledger.settle(ferret, 'invented-send', { owner: 'mailbox' }))?.owner).toBe('mailbox');
  expect(await w.ledger.settle(ferret, 'invented-send', { owner: 'tail' })).toBeUndefined();
  expect(await w.ledger.settle(ferret, 'invented-send', { owner: undefined })).toBeUndefined();
  expect((await w.ledger.settle(ferret, 'invented-send', { fate: 'unaccounted' }))?.owner).toBe('mailbox');
  const reopened = new StateSendLedger(w.state, fixedClock());
  expect((await reopened.list(ferret))[0]?.owner).toBe('mailbox');
  expect((await reopened.settle(ferret, 'invented-send', { owner: 'mailbox' }))?.owner).toBe('mailbox');
});

test('an absent owner remains Mailbox, and neither an absent nor explicit Mailbox owner may become Tail', async () => {
  for (const owner of [undefined, 'mailbox'] as const) {
    const w = world();
    await w.ledger.accept(ferret, record(owner));
    expect(await w.ledger.settle(ferret, 'invented-send', { owner: 'tail' })).toBeUndefined();
    expect((await w.ledger.settle(ferret, 'invented-send', { fate: 'queued' }))?.owner).toBe(owner);
  }
});
