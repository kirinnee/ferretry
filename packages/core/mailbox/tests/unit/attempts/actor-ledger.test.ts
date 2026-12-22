import { expect, test } from 'bun:test';
import { parseSessionId, type LedgerRecord, type SendLedger } from '../../../contract/index.ts';
import { mailboxActorLedger } from '../../../daemon/lib/attempts/actor-ledger.ts';
import type { TailRouting } from '../../../daemon/lib/attempts/routing.ts';

test('no Tail composition preserves the exact actor ledger object', () => {
  const ledger = {} as SendLedger;
  expect(mailboxActorLedger(ledger, undefined)).toBe(ledger);
});

test('all old pane actors exclude Tail rows and ordered deferred rows while public rows remain unchanged', async () => {
  const id = parseSessionId('invented-ferret');
  const row = (sendId: string, change: Partial<LedgerRecord> = {}): LedgerRecord => ({
    sendId,
    acceptedAt: '2026-12-20T00:00:00.000Z',
    acceptedTurn: 0,
    message: 'Invented words.',
    path: 'direct',
    fate: 'accepted',
    ...change,
  });
  const rows = [
    row('ordinary'),
    row('native', { owner: 'tail' }),
    row('deferred', { owner: 'mailbox', untyped: true }),
  ];
  class Ledger {
    writes = 0;
    async list() {
      return rows;
    }
    async accept(_id: string, value: LedgerRecord) {
      return { record: value, created: true };
    }
    async settle() {
      this.writes += 1;
      return rows[0];
    }
    async revise() {
      return rows[0];
    }
    async withdraw() {
      return rows[0];
    }
  }
  const raw = new Ledger();
  const view = mailboxActorLedger(
    raw as unknown as SendLedger,
    {
      trackerRows: async (_id: string, values: readonly LedgerRecord[]) =>
        values.map(value => (value.sendId === 'deferred' ? { ...value, passive: true } : value)),
    } as unknown as TailRouting,
  );
  expect(await view.list(id)).toEqual([rows[0]!]);
  expect(await raw.list()).toEqual(rows);
  expect(rows[1]?.passive).toBeUndefined();
  await view.settle(id, 'ordinary', { fate: 'delivered' });
  expect(raw.writes).toBe(1);
});
