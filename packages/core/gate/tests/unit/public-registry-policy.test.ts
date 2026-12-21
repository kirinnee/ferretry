import { expect, it } from 'bun:test';
import { AUDIT_KIND_NAMES, STEP_UP_ACTS } from '../../contract/policy.ts';
it('names the public registry step-up and the two audit events', () => {
  expect(String(STEP_UP_ACTS.publishRegistry)).toBe('publish-registry');
  expect(AUDIT_KIND_NAMES).toContain('registry.public.changed');
  expect(AUDIT_KIND_NAMES).toContain('registry.guest.opened');
});
