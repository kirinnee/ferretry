import { expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import { KeyedSerialExecutor, parseSessionId, type LedgerRecord, type SendLedger } from '../../../contract/index.ts';
import { SendOwnership } from '../../../daemon/lib/attempts/ownership.ts';
import { MemoryStore } from './support.ts';

function world(remote = false, handed = false) {
  const ferret = parseSessionId('invented-ferret');
  const row = (sendId: string): LedgerRecord => ({
    sendId,
    owner: 'tail',
    acceptedAt: '2026-12-20T00:00:00.000Z',
    acceptedTurn: 0,
    path: 'native-inline',
    message: 'Invented words.',
    fate: 'accepted',
  });
  let rows = handed ? [row('invented-older'), row('invented-missing')] : [row('invented-missing')];
  const store = new MemoryStore();
  if (handed)
    store.entries.set('invented-older', {
      sendId: 'invented-older',
      order: ['app-server'],
      attempts: [{ n: 1, channel: 'app-server', phase: 'handed', at: instantFromEpochMs(1_000) }],
    });
  const delivered: string[] = [];
  const ledger = {
    list: async () => rows,
    settle: async (_id: string, sendId: string, patch: Partial<LedgerRecord>) => {
      rows = rows.map(row => (row.sendId === sendId ? { ...row, ...patch } : row));
      return rows.find(row => row.sendId === sendId);
    },
  } as unknown as SendLedger;
  const ownership = new SendOwnership({
    ferret,
    ledger,
    attempts: store,
    serial: new KeyedSerialExecutor(),
    local: () => !remote,
    dispatchMailbox: async row => {
      delivered.push(row.sendId);
    },
    wakeMailbox: () => {},
    yieldToLoop: async () => {},
  });
  return { rows: () => rows, ownership, delivered };
}

test('a checked missing attempt returns only its exact open row to Mailbox at its existing place', async () => {
  const w = world();
  expect(await w.ownership.returnMissing('invented-missing')).toBe(true);
  expect(w.rows()).toMatchObject([{ sendId: 'invented-missing', owner: 'mailbox', untyped: true }]);
  expect(w.delivered).toEqual(['invented-missing']);
  expect(await w.ownership.returnMissing('invented-missing')).toBe(false);
  expect(w.delivered).toHaveLength(1);
});

test('neither another machine nor an older unanswered hand permits missing-entry fallback', async () => {
  for (const w of [world(true), world(false, true)]) {
    expect(await w.ownership.returnMissing('invented-missing')).toBe(false);
    expect(w.delivered).toEqual([]);
    expect(w.rows().at(-1)?.owner).toBe('tail');
  }
});
