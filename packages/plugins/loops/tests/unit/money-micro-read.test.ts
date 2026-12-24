import { expect, test } from 'bun:test';
import { moneyWorld } from '../support/money-world.ts';
import { MoneyEndpoints, MoneySnapshotSchema } from '../../contract/money.ts';

test('W3: a whole-micro remaining amount stays readable after conversion to USD', async () => {
  const w = await moneyWorld();
  const facts = await w.deps.facts('F12');
  if (facts === undefined) throw new Error('no facts');
  w.deps.facts = async () => ({ ...facts, specVersion: 1, specDigest: '1:invented', specApproved: true });
  await w.add('builder', 3.1);
  await w.money.tick();
  const limits = w.deps.limits();
  w.deps.limits = () => ({ ...limits, projectUsdPerDay: { value: 4.100001, setBy: 'project' } });
  const snapshot = await w.money.snapshot('F12');
  expect(snapshot.leftUsd).toBe(1.000001);
  expect(() => MoneySnapshotSchema.parse(snapshot)).not.toThrow();
});

test('Whole-micro consent accepts its canonical USD representation', () => {
  expect(MoneyEndpoints.allowMoney.request.safeParse({ generation: 1, version: 1, amountUsd: 1.000001 }).success).toBe(
    true,
  );
});

test('Fractional micros remain refused in consent and remaining capacity', () => {
  expect(MoneyEndpoints.allowMoney.request.safeParse({ generation: 1, version: 1, amountUsd: 1.0000011 }).success).toBe(
    false,
  );
  expect(
    MoneySnapshotSchema.safeParse({
      task: 'F12',
      generation: 1,
      version: 1,
      amountUsd: 3,
      settingUsd: 3,
      sentence: 'Invented capacity.',
      leftUsd: 1.0000011,
    }).success,
  ).toBe(false);
});
