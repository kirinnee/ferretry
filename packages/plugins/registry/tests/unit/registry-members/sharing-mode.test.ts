/**
 * SHARING MODE (owner decision 2026-12-21): a code any browser exchanges for its OWN permanent identity, capped by how many
 * exchange it and/or by time. An identity that already holds what the code gives re-enters without using the cap. Ending the
 * code leaves identities; the owner removes one, or all that one code made.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { StoredShare } from '../../../daemon/lib/registry-members/document.ts';
import { admitJoin, admitRedeem, exchanged, shareState } from '../../../daemon/lib/registry-members/admission.ts';
import { pruneShares } from '../../../daemon/lib/registry-members/prune.ts';
import { memberView, shareView } from '../../../daemon/lib/registry-members/views.ts';
import {
  DAY,
  HOUR,
  T0,
  iso,
  joinOf,
  keyId,
  keysOf,
  memberId,
  membersDoc,
  newKey,
  probeOf,
  redeemOf,
  refusedOf,
  registryId,
  rig,
  shareId,
  shareOf,
  sharesDoc,
  singleFor,
  storedMember,
  storedShare,
} from './support.ts';

/** A reservation id as the service makes one: 22 URL-safe characters, so `mbr_‹id›` is a member id. */
const RSV = 'rsvAAAAAAAAAAAAAAAAAAA';

const sharing = (overrides: Partial<StoredShare> = {}): StoredShare =>
  storedShare(1, { memberKind: 'new', uses: { kind: 'multi', cap: 3 }, ...overrides });

const multiRequest = (name: string, extra: { cap?: number; expiresIn?: '7d' | '30d' | '1h' } = {}) => ({
  registryIds: [registryId(1)],
  member: { name },
  ...(extra.expiresIn === undefined ? {} : { expiresIn: extra.expiresIn }),
  uses: extra.cap === undefined ? ({ kind: 'multi' } as const) : ({ kind: 'multi', cap: extra.cap } as const),
});

describe('admitJoin through a sharing code', () => {
  it('should file each exchange under its own new member, never under the one the code names', () => {
    // Arrange
    const probe = { ...probeOf({ shares: sharesDoc(sharing()) }), reservationId: RSV };

    // Act
    const reservation = joinOf(admitJoin(probe));

    // Assert
    should(reservation.memberId).equal(`mbr_${RSV}`);
    should(reservation.memberId).not.equal(memberId(1));
    should(reservation.entry).equal('first-browser');
  });

  it('should need no proof, however many people already exchanged this code', () => {
    // Arrange
    const first = storedMember(7, { keys: keysOf(1, 1) });
    const probe = probeOf({ members: membersDoc(first), shares: sharesDoc(sharing({ used: 1 })) });

    // Act / Assert
    should(admitJoin({ ...probe, reservationId: RSV }).ok).be.true();
  });

  it('should count every exchange and spend the code at its cap', () => {
    // Arrange
    let shares = sharesDoc(sharing({ uses: { kind: 'multi', cap: 2 } }));

    // Act: a join counts when it COMMITS, so each admitted one holds its place until then.
    const one = admitJoin({ ...probeOf({ shares }), reservationId: 'rsvAAAAAAAAAAAAAAAAAAB' });
    shares = one.shares;
    const two = admitJoin({ ...probeOf({ shares }), reservationId: 'rsvAAAAAAAAAAAAAAAAAAC', pending: [joinOf(one)] });
    const three = refusedOf(
      admitJoin({ ...probeOf({ shares: two.shares }), reservationId: RSV, pending: [joinOf(one), joinOf(two)] }),
    );
    const done = exchanged(
      exchanged(shareOf(shares, 1), { clientName: 'A', keyId: keyId(1), at: iso(T0) }, T0),
      { clientName: 'B', keyId: keyId(2), at: iso(T0) },
      T0,
    );

    // Assert
    should(one.shares.shares[0]?.state).equal('live');
    should(two.shares.shares[0]?.state).equal('live');
    should(three.reason).equal('spent');
    should(three.leftLive).be.true();
    should(done.state).equal('spent');
    should(done.used).equal(2);
    should(done.endedAt).equal(iso(T0));
  });

  it('should never spend a code that has no cap, and keep it live while it has no time limit', () => {
    // Arrange
    const { expiresAt: _drop, ...rest } = sharing({ uses: { kind: 'multi' } });
    const open = { ...rest, used: 150 };
    const probe = { ...probeOf({ shares: sharesDoc(open), now: T0 + 400 * DAY }), reservationId: RSV };

    // Act
    const result = admitJoin(probe);

    // Assert
    should(result.ok).be.true();
    should(result.shares.shares[0]?.state).equal('live');
    should(shareState(open, T0 + 400 * DAY)).equal('live');
  });

  it('should hold one slot per exchange in flight, so a full publisher refuses and leaves the code live', () => {
    // Arrange
    const full = Array.from({ length: 128 }, (_, index) => storedMember(index + 10, { keys: keysOf(index + 10, 1) }));
    const probe = { ...probeOf({ members: membersDoc(...full), shares: sharesDoc(sharing()) }), reservationId: RSV };

    // Act
    const result = refusedOf(admitJoin(probe));

    // Assert
    should(result.refusal).equal('members_full');
    should(result.leftLive).be.true();
  });

  it('should not count the code’s own id as a member, so 127 members still leave room for one more', () => {
    // Arrange
    const most = Array.from({ length: 127 }, (_, index) => storedMember(index + 10, { keys: keysOf(index + 10, 1) }));
    const probe = { ...probeOf({ members: membersDoc(...most), shares: sharesDoc(sharing()) }), reservationId: RSV };

    // Act / Assert
    should(admitJoin(probe).ok).be.true();
  });
});

describe('admitRedeem through a sharing code', () => {
  const gives = [registryId(1), registryId(2)];

  it('should recognise an identity that holds everything the code gives, and use nothing', () => {
    // Arrange
    const holder = storedMember(2, { registryIds: gives, keys: keysOf(1, 1) });
    const share = sharing({ registryIds: gives, used: 2 });
    const probe = probeOf({ members: membersDoc(holder), shares: sharesDoc(share) });

    // Act
    const result = admitRedeem(probe, memberId(2));

    // Assert
    should(redeemOf(result).added).eql([]);
    should(result.shares).equal(probe.shares);
  });

  it('should recognise an identity this very code made, even after the owner took one registry from it', () => {
    // Arrange
    const holder = storedMember(2, { registryIds: [registryId(1)], keys: keysOf(1, 1), viaShareId: shareId(1) });
    const probe = probeOf({ members: membersDoc(holder), shares: sharesDoc(sharing({ registryIds: gives })) });

    // Act
    const result = admitRedeem(probe, memberId(2));

    // Assert
    should(redeemOf(result).added).eql([]);
    should(result.shares).equal(probe.shares);
  });

  it('should refuse a member who lacks what the code gives, leave the code live and burn nothing', () => {
    // Arrange
    const other = storedMember(2, { registryIds: [registryId(1)], keys: keysOf(1, 1) });
    const probe = probeOf({ members: membersDoc(other), shares: sharesDoc(sharing({ registryIds: gives })) });

    // Act
    const result = refusedOf(admitRedeem(probe, memberId(2)));

    // Assert
    should(result.refusal).equal('share_other_member');
    should(result.leftLive).be.true();
    should(result.shares).equal(probe.shares);
    should(result.crossMember).be.undefined();
  });
});

describe('a sharing code in the stored shares', () => {
  it('should read as live with no expiry, and be forgotten 30 days after its last use', () => {
    // Arrange
    const { expiresAt: _drop, ...rest } = sharing({ uses: { kind: 'multi' }, state: 'ended' });
    const ended = { ...rest, usedBy: [{ clientName: 'Chrome', keyId: 'mk_AAAAAAAAAAAAAAAAAAAAAA', at: iso(T0) }] };

    // Act / Assert
    should(pruneShares(sharesDoc(ended), T0 + 29 * DAY).shares).have.length(1);
    should(pruneShares(sharesDoc(ended), T0 + 31 * DAY).shares).have.length(0);
  });

  it('should show no expiry and which code made a member, and nothing else', () => {
    // Arrange
    const { expiresAt: _drop, ...rest } = sharing({ uses: { kind: 'multi', cap: 5 } });
    const member = storedMember(2, { viaShareId: shareId(1) });

    // Act
    const share = shareView(rest, T0);

    // Assert
    should('expiresAt' in share).be.false();
    should(memberView(member).viaShareId).equal(shareId(1));
    should('viaShareId' in memberView(storedMember(3))).be.false();
  });
});

describe('RegistryMemberService with a sharing code', () => {
  it('should mint a code with a cap and no time limit, naming no one', async () => {
    // Arrange
    const r = await rig();

    // Act
    const minted = await r.service.mint(multiRequest('Workshop', { cap: 30 }));

    // Assert
    should('expiresAt' in minted.share).be.false();
    should(minted.share.uses).eql({ kind: 'multi', cap: 30 });
    should(minted.share.memberLabel).equal('Workshop');
  });

  it('should mint a 30 day code', async () => {
    // Arrange
    const r = await rig();

    // Act
    const minted = await r.service.mint(multiRequest('Course', { expiresIn: '30d' }));

    // Assert
    should(minted.share.expiresAt).equal(iso(T0 + 30 * DAY));
  });

  it('should make one member per exchange, named after the code and numbered, each listed under it', async () => {
    // Arrange
    const r = await rig();
    const { code, share } = await r.service.mint(multiRequest('Workshop', { cap: 5 }));
    const join = async (n: number) => {
      const admitted = r.service.admitJoin(code, T0);
      await admitted.persisted;
      return await r.service.commit(joinOf(admitted), newKey(n));
    };

    // Act
    const first = await join(1);
    const second = await join(2);

    // Assert
    should(first.memberId).not.equal(second.memberId);
    should([first.label, second.label]).eql(['Workshop 1', 'Workshop 2']);
    const listed = (await r.service.listMembers()).members;
    should(listed.map(member => member.viaShareId)).eql([share.shareId, share.shareId]);
    should(listed.every(member => member.keys.length === 1)).be.true();
  });

  it('should keep the code open when one identity is removed, and remove only that identity', async () => {
    // Arrange
    const r = await rig();
    const { code, share } = await r.service.mint(multiRequest('Workshop', { cap: 5 }));
    const a = r.service.admitJoin(code, T0);
    const first = await r.service.commit(joinOf(a), newKey(1));
    const b = r.service.admitJoin(code, T0);
    const second = await r.service.commit(joinOf(b), newKey(2));

    // Act
    const revoked = await r.service.revokeMember(first.memberId);

    // Assert
    should(revoked.sharesEnded).equal(0);
    should((await r.service.listMembers()).members.map(member => member.memberId)).eql([second.memberId]);
    should((await r.service.listShares()).shares.find(entry => entry.shareId === share.shareId)?.state).equal('live');
  });

  it('should leave every identity in place when the code is ended', async () => {
    // Arrange
    const r = await rig();
    const { code, share } = await r.service.mint(multiRequest('Workshop', { cap: 5 }));
    await r.service.commit(joinOf(r.service.admitJoin(code, T0)), newKey(1));

    // Act
    const ended = await r.service.endShare(share.shareId);

    // Assert
    should(ended.state).equal('ended');
    should((await r.service.listMembers()).members).have.length(1);
  });

  it('should not reserve the code’s name as a person, so an invite for that name is still free', async () => {
    // Arrange
    const r = await rig();
    await r.service.mint(multiRequest('Workshop', { cap: 5 }));

    // Act
    const minted = await r.service.mint(singleFor('Workshop'));

    // Assert
    should(minted.share.memberLabel).equal('Workshop');
  });

  it('should take the next free name when the numbered one is already somebody’s', async () => {
    // Arrange
    const r = await rig({ members: membersDoc(storedMember(9, { label: 'Workshop 1' })) });
    const { code } = await r.service.mint(multiRequest('Workshop', { cap: 5 }));

    // Act
    const joined = await r.service.commit(joinOf(r.service.admitJoin(code, T0)), newKey(1));

    // Assert
    should(joined.label).equal('Workshop 1 (2)');
  });

  it('should let a browser that already belongs to the code re-enter it without using the cap', async () => {
    // Arrange
    const r = await rig();
    const { code, share } = await r.service.mint(multiRequest('Workshop', { cap: 2 }));
    const joined = await r.service.commit(joinOf(r.service.admitJoin(code, T0)), newKey(1));

    // Act
    const again = r.service.admitRedeem(code, joined.memberId, T0 + HOUR / 2);
    await again.persisted;
    await r.service.commitRedeem(redeemOf(again), { keyId: joined.keyId, clientName: 'Browser 1' });

    // Assert
    const view = (await r.service.listShares()).shares.find(entry => entry.shareId === share.shareId);
    should(view?.state).equal('live');
    should(view?.usedBy).have.length(1);
    const second = await r.service.commit(joinOf(r.service.admitJoin(code, T0)), newKey(2));
    should(second.label).equal('Workshop 2');
    should(refusedOf(r.service.admitJoin(code, T0)).reason).equal('spent');
  });
});
