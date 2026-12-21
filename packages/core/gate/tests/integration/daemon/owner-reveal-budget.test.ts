import { expect, test } from 'bun:test';
import { state } from '@ferretry/kernel/host';
import { OwnerRevealLedgerFile } from '../../../contract/owner-reveal-ledger.ts';
import { StateOwnerRevealBudget } from '../../../daemon/adapters/owner-reveal-budget.ts';

test('the shared cap commits atomically and survives a restart; it expires after an hour', async () => {
  const fs = state.createMemoryHostFs();
  const port = () =>
    state.createStatePort({ home: '/home/test', pluginId: 'gate', files: [OwnerRevealLedgerFile], fs });
  const budget = new StateOwnerRevealBudget(port());
  const slots = await Promise.all(Array.from({ length: 11 }, (_, index) => budget.take(`phone-${index}`, 0)));
  expect(slots.filter(Boolean)).toHaveLength(10);
  const restarted = new StateOwnerRevealBudget(port());
  expect(await restarted.take('new-phone', 0)).toBe(false);
  expect(await restarted.take('new-phone', 3_600_000)).toBe(true);
  const stored = await port().read(OwnerRevealLedgerFile);
  expect(stored.ok && stored.value?.reveals).toEqual([{ device: 'new-phone', at: 3_600_000 }]);
});

test('unreadable or unwritable budget refuses instead of treating the ledger as empty', async () => {
  const fs = state.createMemoryHostFs();
  await fs.writeAtomic('/home/test/state/gate/owner-reveals.json', '{broken', 0o600);
  const port = state.createStatePort({ home: '/home/test', pluginId: 'gate', files: [OwnerRevealLedgerFile], fs });
  await expect(new StateOwnerRevealBudget(port).take('phone', 0)).rejects.toThrow('budget could not be checked');
});
