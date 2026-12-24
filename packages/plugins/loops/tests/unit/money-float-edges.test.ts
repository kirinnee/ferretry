import { expect, test } from 'bun:test';
import { moneyWorld } from '../support/money-world.ts';
import { MoneySnapshotSchema } from '../../contract/money.ts';
import { WorkApproveRequestSchema } from '@ferretry/plugin-board/contract';

async function remainder(spent: number, oldRunLimit: number, projectDay: number) {
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  w.deps.facts = async () => ({ ...facts, specVersion: 1, specDigest: '1:invented', specApproved: true });
  const defaults = w.deps.limits();
  let limits: ReturnType<typeof w.deps.limits> = {
    ...defaults,
    runUsd: { value: oldRunLimit, setBy: 'project' as const },
  };
  w.deps.limits = () => limits;
  await w.add('builder', spent);
  await w.money.tick();
  limits = { ...defaults, projectUsdPerDay: { value: projectDay, setBy: 'project' } };
  return { ...w, snapshot: await w.money.snapshot('F12') };
}

test('0.1 + 0.2 is priced in whole micros and publishes an exact $0.30 remainder', async () => {
  const w = await remainder(0.1 + 0.2, 0.1, 0.6);
  const spend = w.spends.get('builder');
  expect(spend?.status === 'read' ? spend.cost.usdMicros : undefined).toBe(300_000);
  expect(w.snapshot).toMatchObject({ allowAvailable: true, leftUsd: 0.3 });
  expect(() => MoneySnapshotSchema.parse(w.snapshot)).not.toThrow();
});

test('a limit minus used ending in .299999 is rounded to its whole-micro remainder and remains readable', async () => {
  const w = await remainder(1.100001, 1, 2.4);
  expect(w.snapshot).toMatchObject({ allowAvailable: true, leftUsd: 1.299999 });
  expect(() => MoneySnapshotSchema.parse(w.snapshot)).not.toThrow();
});

test('Board maxUsd has no multiply-to-integer rejection for a canonical whole-micro input', () => {
  expect(WorkApproveRequestSchema.safeParse({ version: 1, maxUsd: 1.000001 }).success).toBe(true);
});
