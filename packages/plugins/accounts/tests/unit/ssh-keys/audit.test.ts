import { expect, test } from 'bun:test';
import { AUDIT } from '../../../contract/policy.ts';

test('issuing an SSH plan has its own audit event and never claims an SSH success', () => {
  expect(AUDIT).toHaveProperty('sshPlanIssued', 'accounts.ssh-plan-issued');
  expect(AUDIT).not.toHaveProperty('sshUsed');
});
