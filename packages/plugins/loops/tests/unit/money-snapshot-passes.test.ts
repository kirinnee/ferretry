import { expect, test } from 'bun:test';
import { MoneySnapshotSchema } from '../../contract/money.ts';

test('a money snapshot carries the door’s own word that a refusal passes, and still refuses a key it does not know', () => {
  const base = {
    task: 'F12',
    generation: 1,
    version: 1,
    amountUsd: 3,
    settingUsd: 3,
    sentence: 'Other ferrets’ reserves fill the limit.',
    allowAvailable: false,
  };
  const parsed = MoneySnapshotSchema.safeParse({ ...base, refusal: { kind: 'needs-yes', scope: 'run', passes: true } });
  expect(parsed.success).toBe(true);
  expect(MoneySnapshotSchema.safeParse({ ...base, refusal: { kind: 'needs-yes', passes: false } }).success).toBe(false);
  expect(MoneySnapshotSchema.safeParse({ ...base, refusal: { kind: 'needs-yes', invented: true } }).success).toBe(
    false,
  );
});
