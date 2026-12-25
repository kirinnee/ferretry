import { describe, it } from 'bun:test';
import type { OwnerReachView } from '@ferretry/core-vault/contract';
import should from 'should';
import { phoneReachOf } from '../../../../daemon/adapters/phone-approval/reach.ts';

/** The rule's answer as the phone approval reads it: who is told is the lead's ID, never its call name. */
const above = (over: Partial<Extract<OwnerReachView, { allowed: false }>> = {}): OwnerReachView => ({
  allowed: false,
  sentence: 'x',
  interactiveAbove: false,
  ...over,
});

describe('phoneReachOf', () => {
  it("should read the owner's own ferret as nothing (its push goes as ever)", () => {
    should(phoneReachOf({ allowed: true })).be.undefined();
  });

  it('should tell a lead whose name is not its id by its ID', () => {
    should(phoneReachOf(above({ lead: 'willow', leadId: 'ses-9f3a' }))).eql({ lead: 'ses-9f3a' });
  });

  it('should say "by itself, nobody to tell" when nothing runs above, or the lead has no id, or the rule cannot be read', () => {
    should(phoneReachOf(above())).eql({});
    should(phoneReachOf(above({ lead: 'willow' }))).eql({});
    should(phoneReachOf(undefined)).eql({});
  });
});
