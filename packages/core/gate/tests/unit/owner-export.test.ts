import { expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import {
  claimOwnerValue,
  OwnerExportSubjectSchema,
  STEP_UP_ACTS,
  stepUpSkippableAtMachine,
  type OwnerValueTarget,
} from '../../contract/index.ts';
import { OwnerValueStages } from '../../daemon/lib/owner-values.ts';
import { ownerValueSubject } from '../../daemon/lib/owner-value-subject.ts';

const target: OwnerValueTarget = { kind: 'export', accounts: ['WORK'], seeds: false, recoveryCodes: false };

test('export subjects bind the exact selection digest and a one-use nonce', () => {
  const nonce = '1'.repeat(24);
  const subject = ownerValueSubject(target, nonce);
  expect(OwnerExportSubjectSchema.safeParse(subject).success).toBe(true);
  expect(ownerValueSubject(target, '2'.repeat(24))).not.toBe(subject);
  expect(ownerValueSubject({ ...target, seeds: true }, nonce)).not.toBe(subject);
  expect(ownerValueSubject({ ...target, recoveryCodes: true }, nonce)).not.toBe(subject);
  expect(ownerValueSubject({ ...target, accounts: ['OTHER'] }, nonce)).not.toBe(subject);
  expect(ownerValueSubject({ kind: 'account', account: 'WORK', field: 'password' }, nonce)).toBe(`rv_${nonce}`);
  expect(stepUpSkippableAtMachine(STEP_UP_ACTS.exportAccounts)).toBe(false);
});

test('an export proof takes only its staged selection once, even unlocked, and spends one slot of the shared reveal ledger', async () => {
  let sequence = 0,
    revealSlots = 0,
    proof = '';
  const stages = new OwnerValueStages({
    now: () => 0,
    newSubject: selected => ownerValueSubject(selected, (++sequence).toString(16).padStart(24, '0')),
    takeReveal: async () => {
      revealSlots++;
      return true;
    },
    record: async () => {},
  });
  const call = {
    claimFreshStepUp: (act: unknown, subject: unknown) => {
      if (act !== STEP_UP_ACTS.exportAccounts || subject !== proof) return false;
      proof = '';
      return true;
    },
  } as unknown as CallContext;
  const refused = await claimOwnerValue(call, stages, 'phone', target, 'fleet');
  const demand = JSON.parse(refused?.body ?? '{}').demand;
  expect(demand.act).toBe('export-accounts');
  proof = demand.subject;
  expect(stages.subjectOf(proof, 'phone', STEP_UP_ACTS.revealValue)).toBeUndefined();
  expect(stages.subjectOf(proof, 'other', STEP_UP_ACTS.exportAccounts)).toBeUndefined();
  expect(String(stages.subjectOf(proof, 'phone', STEP_UP_ACTS.exportAccounts))).toBe(proof);
  expect((await claimOwnerValue(call, stages, 'phone', { ...target, seeds: true }, 'fleet'))?.status).toBe(403);
  expect(await claimOwnerValue(call, stages, 'phone', target, 'fleet')).toBeUndefined();
  expect((await claimOwnerValue(call, stages, 'phone', target, 'fleet'))?.status).toBe(403);
  expect(revealSlots).toBe(1);
  const pending = stages.stage('phone', target);
  stages.revoke('phone');
  expect(stages.subjectOf(pending, 'phone', STEP_UP_ACTS.exportAccounts)).toBeUndefined();
});

test('a full shared ledger refuses an export in words that name exports, and spends no stage twice', async () => {
  const stages = new OwnerValueStages({
    now: () => 0,
    newSubject: selected => ownerValueSubject(selected, '1'.repeat(24)),
    takeReveal: async () => false,
    record: async () => {},
  });
  await expect(stages.consume(stages.stage('phone', target), 'phone')).rejects.toThrow('Ten reveals and exports');
  await expect(stages.consume(stages.stage('phone', target), 'phone')).rejects.toThrow('Ten reveals and exports');
});
