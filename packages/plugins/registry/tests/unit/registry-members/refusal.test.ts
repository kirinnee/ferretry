import { describe, it } from 'bun:test';
import { REGISTRY_SHARE_REFUSALS } from '../../../daemon/lib/boundary.ts';
import should from 'should';
import {
  REGISTRY_MEMBER_REFUSALS,
  REGISTRY_MEMBER_STATUS,
  RegistryMemberRefusal,
  isShareRefusal,
} from '../../../daemon/lib/registry-members/refusal.ts';

describe('RegistryMemberRefusal', () => {
  it('should carry the code and the sentence a person reads', () => {
    // Arrange / Act
    const refusal = new RegistryMemberRefusal('shares_full', 'End one first.');

    // Assert
    should(refusal).be.instanceOf(Error);
    should(refusal.refusal).equal('shares_full');
    should(refusal.message).equal('End one first.');
    should(refusal.name).equal('RegistryMemberRefusal');
  });

  it("should list every protocol refusal and this machine's own six", () => {
    // Arrange / Act / Assert
    should([...REGISTRY_MEMBER_REFUSALS]).eql([
      ...REGISTRY_SHARE_REFUSALS,
      'shares_full',
      'registries_full',
      'share_link_unavailable',
      'store_damaged',
      'new_passkey_multi',
      'share_not_live',
    ]);
  });
});

describe('isShareRefusal', () => {
  it('should be true for each refusal the wire knows', () => {
    // Arrange / Act / Assert
    for (const code of REGISTRY_SHARE_REFUSALS) should(isShareRefusal(code)).be.true();
  });

  it('should be false for the refusals only this machine makes', () => {
    // Arrange / Act / Assert
    for (const code of ['shares_full', 'registries_full', 'share_link_unavailable', 'store_damaged'] as const)
      should(isShareRefusal(code)).be.false();
  });
});

describe('REGISTRY_MEMBER_STATUS', () => {
  it('should answer every refusal there is, and only with a status a person can act on', () => {
    // Arrange / Act / Assert
    should(Object.keys(REGISTRY_MEMBER_STATUS).sort()).eql([...REGISTRY_MEMBER_REFUSALS].sort());
    should(REGISTRY_MEMBER_STATUS).eql({
      share_refused: 409,
      share_other_member: 409,
      share_new_member: 409,
      member_exists: 409,
      members_full: 409,
      member_unknown: 404,
      member_key_unknown: 404,
      registry_unknown: 404,
      share_unknown: 404,
      shares_full: 409,
      registries_full: 409,
      share_link_unavailable: 503,
      store_damaged: 500,
      new_passkey_multi: 400,
      share_not_live: 409,
    });
  });
});
