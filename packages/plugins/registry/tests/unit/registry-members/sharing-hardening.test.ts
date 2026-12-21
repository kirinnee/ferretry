/**
 * SHARING MODE, security round 1 (PR 4084): a stranger holding a link must never be able to break storage or the owner's
 * controls, take a name that belongs to somebody else, keep the browser guard open for ever, or outlive Remove all.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import {
  REGISTRY_SHARE_HISTORY_MAX,
  REGISTRY_SHARE_USED_MAX,
  RegistryMemberListSchema,
  RegistryShareListSchema,
  RegistryShareMintRequestSchema,
} from '../../../daemon/lib/boundary.ts';
import { shareState } from '../../../daemon/lib/registry-members/admission.ts';
import { SharesDocumentSchema, type StoredShare } from '../../../daemon/lib/registry-members/document.ts';
import { pruneShares } from '../../../daemon/lib/registry-members/prune.ts';
import {
  DAY,
  HOUR,
  T0,
  codeOf,
  iso,
  joinOf,
  keyId,
  keysOf,
  memberId,
  membersDoc,
  multiNamed,
  newKey,
  refusal,
  refusedOf,
  registryId,
  rig,
  shareId,
  sharesDoc,
  singleNamed,
  storedMember,
  storedShare,
} from './support.ts';

const uses = (count: number): StoredShare['usedBy'] =>
  Array.from({ length: count }, (_, index) => ({
    clientName: `Browser ${String(index)}`,
    keyId: keyId(index + 1),
    at: iso(T0 - (count - index) * HOUR),
  }));

const noExpiry = (overrides: Partial<StoredShare> = {}): StoredShare => {
  const { expiresAt: _drop, ...rest } = storedShare(1, { uses: { kind: 'multi', cap: 3 }, ...overrides });
  return rest;
};

const noExpiryNoCap = (overrides: Partial<StoredShare> = {}): StoredShare => {
  const { expiresAt: _drop, ...rest } = storedShare(1, { uses: { kind: 'multi' }, ...overrides });
  return rest;
};

/** A code with no cap and no time limit that has been exchanged as often as a share file can say, with a full history. */
const busy = (overrides: Partial<StoredShare> = {}): StoredShare =>
  noExpiryNoCap({ used: REGISTRY_SHARE_USED_MAX, usedBy: uses(REGISTRY_SHARE_HISTORY_MAX), ...overrides });

describe('a sharing identity and a reserved user ID', () => {
  it('should never take a name a live invitation holds for somebody who has not joined yet', async () => {
    // Arrange
    const r = await rig();
    await r.service.mint(singleNamed('Workshop 1'));
    const { code } = await r.service.mint(multiNamed('Workshop', 5));

    // Act
    const joined = await r.service.commit(joinOf(r.service.admitJoin(code, T0)), newKey(1));

    // Assert
    should(joined.label).equal('Workshop 1 (2)');
  });

  it('should never take a name a join in flight for a named invitation holds', async () => {
    // Arrange
    const r = await rig();
    const named = await r.service.mint(singleNamed('Workshop 1'));
    const inFlight = r.service.admitJoin(named.code, T0);
    const { code } = await r.service.mint(multiNamed('Workshop', 5));

    // Act
    const joined = await r.service.commit(joinOf(r.service.admitJoin(code, T0)), newKey(1));

    // Assert
    should(joined.label).equal('Workshop 1 (2)');
    should(inFlight.ok).be.true();
  });

  it('should still give the named invitation its own name when it joins after a sharing identity was made', async () => {
    // Arrange
    const r = await rig();
    const named = await r.service.mint(singleNamed('Workshop 1'));
    const { code } = await r.service.mint(multiNamed('Workshop', 5));
    await r.service.commit(joinOf(r.service.admitJoin(code, T0)), newKey(1));

    // Act
    const joined = await r.service.commit(joinOf(r.service.admitJoin(named.code, T0)), newKey(2));

    // Assert
    should(joined.label).equal('Workshop 1');
    should(r.renamed).have.length(0);
  });

  it('should answer a name lookup with the person an invitation reserved it for, not a member that holds it too', async () => {
    // Arrange: a document from before names were checked against reservations holds both.
    const holder = storedMember(5, { label: 'Workshop 1', viaShareId: shareId(9) });
    const r = await rig({
      members: membersDoc(holder),
      shares: sharesDoc(storedShare(1, { memberId: memberId(7), memberLabel: 'Workshop 1', memberKind: 'new' })),
    });

    // Act
    const listed = await r.service.listMembers('workshop 1');

    // Assert
    should(listed.match).equal(memberId(7));
  });
});

describe('a busy sharing code and its counters', () => {
  it('should not count an exchange whose join is refused at commit', async () => {
    // Arrange
    const r = await rig();
    const { code } = await r.service.mint(multiNamed('Workshop', 3));
    await r.service.commit(joinOf(r.service.admitJoin(code, T0)), newKey(1));
    const again = r.service.admitJoin(code, T0);

    // Act
    const refused = await refusal(() => r.service.commit(joinOf(again), newKey(1)));

    // Assert
    should(refused.refusal).equal('share_refused');
    should((await r.service.listShares()).shares[0]?.used).equal(1);
  });

  it('should count an exchange only when its join commits, and spend the code at its cap', async () => {
    // Arrange
    const r = await rig();
    const { code } = await r.service.mint(multiNamed('Workshop', 2));

    // Act
    const first = r.service.admitJoin(code, T0);
    const duringFirst = (await r.service.listShares()).shares[0];
    await r.service.commit(joinOf(first), newKey(1));
    const afterFirst = (await r.service.listShares()).shares[0];
    await r.service.commit(joinOf(r.service.admitJoin(code, T0)), newKey(2));
    const afterSecond = (await r.service.listShares()).shares[0];

    // Assert
    should([duringFirst?.used, afterFirst?.used, afterSecond?.used]).eql([0, 1, 2]);
    should([duringFirst?.state, afterFirst?.state, afterSecond?.state]).eql(['live', 'live', 'spent']);
  });

  it('should hold a place for each join in flight so the cap is never passed, and give it back when a join fails', async () => {
    // Arrange
    const r = await rig();
    const { code } = await r.service.mint(multiNamed('Workshop', 2));
    const first = joinOf(r.service.admitJoin(code, T0));
    const second = r.service.admitJoin(code, T0);

    // Act
    const third = refusedOf(r.service.admitJoin(code, T0));
    await r.service.release(first);
    const fourth = r.service.admitJoin(code, T0);

    // Assert
    should(second.ok).be.true();
    should(third.reason).equal('spent');
    should(third.leftLive).be.true();
    should(fourth.ok).be.true();
  });

  it('should keep a code with no cap running past the stored counter, never writing a document the schema refuses', async () => {
    // Arrange
    const r = await rig({ shares: sharesDoc(busy()) });

    // Act
    for (let n = 1; n <= 3; n += 1) await r.service.commit(joinOf(r.service.admitJoin(codeOf(1), T0)), newKey(n));

    // Assert
    const stored = r.shares.document.shares[0];
    should(stored?.used).equal(REGISTRY_SHARE_USED_MAX);
    should(stored?.usedBy).have.length(REGISTRY_SHARE_HISTORY_MAX);
    should(stored?.usedBy.at(-1)?.clientName).equal('Browser 3');
    should(() => SharesDocumentSchema.parse(r.shares.document)).not.throw();
  });

  it('should still end a code, mint another and end that, however busy the first has been', async () => {
    // Arrange
    const r = await rig({ shares: sharesDoc(busy()) });
    await r.service.commit(joinOf(r.service.admitJoin(codeOf(1), T0)), newKey(1));

    // Act
    const other = await r.service.mint(multiNamed('Other', 5));
    const endedOther = await r.service.endShare(other.share.shareId);
    const endedBusy = await r.service.endShare(shareId(1));

    // Assert
    should([endedOther.state, endedBusy.state]).eql(['ended', 'ended']);
  });

  it('should list a code with a long history so the owner view still loads', async () => {
    // Arrange
    const r = await rig({
      shares: sharesDoc(busy({ used: 5_000 })),
      members: membersDoc(storedMember(2, { viaShareId: shareId(1) })),
    });

    // Act
    const shares = await r.service.listShares();
    const members = await r.service.listMembers();

    // Assert
    should(RegistryShareListSchema.safeParse(shares).success).be.true();
    should(RegistryMemberListSchema.safeParse(members).success).be.true();
    should(shares.shares[0]?.used).equal(5_000);
    should(shares.shares[0]?.usedBy).have.length(REGISTRY_SHARE_HISTORY_MAX);
  });

  it('should name the next exchange by the whole count, not by how much history is kept', async () => {
    // Arrange
    const r = await rig({ shares: sharesDoc(busy({ used: 70 })) });

    // Act
    const joined = await r.service.commit(joinOf(r.service.admitJoin(codeOf(1), T0)), newKey(1));

    // Assert
    should(joined.label).equal('Member 1 71');
  });
});

describe('an idle code with no expiry', () => {
  const idle = (overrides: Partial<StoredShare> = {}): StoredShare =>
    noExpiry({
      createdAt: iso(T0 - 90 * DAY),
      used: 1,
      usedBy: [{ clientName: 'Old', keyId: keyId(1), at: iso(T0 - 45 * DAY) }],
      uses: { kind: 'multi', cap: 2 },
      ...overrides,
    });

  it('should still let its final exchange join, and keep the spent code listed', async () => {
    // Arrange
    const r = await rig({ shares: sharesDoc(idle()) });

    // Act
    const joined = await r.service.commit(joinOf(r.service.admitJoin(codeOf(1), T0)), newKey(1));

    // Assert
    should(joined.label).equal('Member 1 2');
    const view = (await r.service.listShares()).shares[0];
    should(view?.state).equal('spent');
    should(view?.used).equal(2);
    should(r.members.document.members).have.length(1);
  });

  it('should keep a code the owner ends listed as ended until the normal sweep', async () => {
    // Arrange
    const r = await rig({ shares: sharesDoc(idle()) });

    // Act
    const ended = await r.service.endShare(shareId(1));

    // Assert
    should(ended.state).equal('ended');
    should((await r.service.listShares()).shares).have.length(1);
    r.clock.now = T0 + 29 * DAY;
    await r.service.sweep();
    should((await r.service.listShares()).shares).have.length(1);
    r.clock.now = T0 + 31 * DAY;
    await r.service.sweep();
    should((await r.service.listShares()).shares).have.length(0);
  });

  it('should forget a share 30 days after its END, whatever its last use or making was', () => {
    // Arrange
    const ended = idle({ state: 'spent', endedAt: iso(T0) });

    // Act / Assert
    should(pruneShares(sharesDoc(ended), T0 + 29 * DAY).shares).have.length(1);
    should(pruneShares(sharesDoc(ended), T0 + 31 * DAY).shares).have.length(0);
  });

  it('should treat a code that stopped before it was marked as ended by its making', () => {
    // Arrange
    const old = idle({ state: 'ended' });

    // Act / Assert
    should(pruneShares(sharesDoc(old), T0 - 61 * DAY).shares).have.length(1);
    should(pruneShares(sharesDoc(old), T0 - 59 * DAY).shares).have.length(0);
  });

  it('should keep a share that only the clock expired until 30 days after its expiry', () => {
    // Arrange
    const expired = storedShare(2, { expiresAt: iso(T0 - DAY), usedBy: [] });

    // Act / Assert
    should(shareState(expired, T0)).equal('expired');
    should(pruneShares(sharesDoc(expired), T0 + 28 * DAY).shares).have.length(1);
    should(pruneShares(sharesDoc(expired), T0 + 30 * DAY).shares).have.length(0);
  });
});

describe('the browser guard and a code with no expiry', () => {
  it('should close when the last exchange spends the code', async () => {
    // Arrange
    const r = await rig();
    const { code } = await r.service.mint({
      registryIds: [registryId(1)],
      member: { name: 'Open' },
      uses: { kind: 'multi', cap: 2 },
    });
    r.clock.now = T0 + HOUR;
    should(r.service.window.live()).be.true();

    // Act
    await r.service.commit(joinOf(r.service.admitJoin(code, r.clock.now)), newKey(1));
    should(r.service.window.live()).be.true();
    await r.service.commit(joinOf(r.service.admitJoin(code, r.clock.now)), newKey(2));
    r.clock.now = T0 + 2 * HOUR;

    // Assert
    should(r.service.window.live()).be.false();
    should(r.service.window.liveSince(T0 + 90 * 60 * 1_000)).be.false();
  });

  it('should close when the owner ends it', async () => {
    // Arrange
    const r = await rig();
    const { share } = await r.service.mint({
      registryIds: [registryId(1)],
      member: { name: 'Open' },
      uses: { kind: 'multi', cap: 2 },
    });

    // Act
    await r.service.endShare(share.shareId);
    r.clock.now = T0 + HOUR;

    // Assert
    should(r.service.window.live()).be.false();
  });

  it('should close once a write that ended it has committed, and not before', async () => {
    // Arrange
    const r = await rig();
    const { share } = await r.service.mint({
      registryIds: [registryId(1)],
      member: { name: 'Open' },
      uses: { kind: 'multi', cap: 2 },
    });
    r.shares.failNext = 1;

    // Act
    await r.service.endShare(share.shareId).catch(() => undefined);
    r.clock.now = T0 + HOUR;

    // Assert
    should(r.service.window.live()).be.true();
  });

  it('should close the interval of an expiring code once the sweep forgets it, and keep what it proved', async () => {
    // Arrange
    const r = await rig();
    await r.service.mint(singleNamed('Alice'));

    // Act: 31 days on, the code is long over and the sweep forgets it.
    r.clock.now = T0 + 31 * DAY;
    await r.service.sweep();

    // Assert
    should(r.shares.document.shares).have.length(0);
    should(r.service.window.live()).be.false();
    should(r.service.window.liveSince(T0 + 30 * 60 * 1_000)).be.true();
    should(r.service.window.liveSince(T0 + 2 * HOUR)).be.false();
  });

  it('should close when a join spends a single-use code at admission', async () => {
    // Arrange
    const r = await rig();
    const named = await r.service.mint(singleNamed('Alice'));

    // Act
    const admitted = r.service.admitJoin(named.code, T0);
    await admitted.persisted;
    r.clock.now = T0 + 5 * 60 * 1_000;

    // Assert
    should(r.service.window.live()).be.false();
  });
});

describe('Remove all identities of one code', () => {
  const sharingRig = async () => {
    const r = await rig();
    const minted = await r.service.mint(multiNamed('Workshop', 10));
    const joined = [] as string[];
    for (let n = 1; n <= 3; n += 1) {
      const admitted = r.service.admitJoin(minted.code, T0);
      joined.push((await r.service.commit(joinOf(admitted), newKey(n))).memberId);
    }
    return { r, minted, joined };
  };

  it('should remove every identity the code made, on the daemon, and leave everybody else', async () => {
    // Arrange
    const { r, minted } = await sharingRig();
    const other = await r.service.mint(multiNamed('Other', 3));
    await r.service.commit(joinOf(r.service.admitJoin(other.code, T0)), newKey(9));

    // Act
    const answer = await r.service.removeIdentitiesOf(minted.share.shareId);

    // Assert
    should(answer).eql({ shareId: minted.share.shareId, removed: 3, failed: [] });
    should((await r.service.listMembers()).members.map(member => member.label)).eql(['Other 1']);
  });

  it('should remove an identity made after the owner’s list was loaded', async () => {
    // Arrange
    const { r, minted } = await sharingRig();
    const before = (await r.service.listMembers()).members;
    await r.service.commit(joinOf(r.service.admitJoin(minted.code, T0)), newKey(4));

    // Act
    const answer = await r.service.removeIdentitiesOf(minted.share.shareId);

    // Assert
    should(before).have.length(3);
    should(answer.removed).equal(4);
    should((await r.service.listMembers()).members).have.length(0);
  });

  it('should refuse a join that was already admitted when the owner removed them all', async () => {
    // Arrange
    const { r, minted } = await sharingRig();
    const inFlight = joinOf(r.service.admitJoin(minted.code, T0));

    // Act
    await r.service.removeIdentitiesOf(minted.share.shareId);
    const refused = await refusal(() => r.service.commit(inFlight, newKey(5)));

    // Assert
    should(refused.refusal).equal('share_refused');
    should((await r.service.listMembers()).members).have.length(0);
  });

  it('should report each failure, keep going, and finish them when asked again', async () => {
    // Arrange
    const { r, minted, joined } = await sharingRig();
    r.members.failNext = 1;

    // Act
    const first = await r.service.removeIdentitiesOf(minted.share.shareId);
    const again = await r.service.removeIdentitiesOf(minted.share.shareId);

    // Assert
    should(first.removed).equal(2);
    should(first.failed).have.length(1);
    should(joined).containEql(first.failed[0]?.memberId);
    should(again.removed).equal(1);
    should(again.failed).eql([]);
    should(r.members.document.members).have.length(0);
  });

  it('should answer an unknown code with nothing removed only when identities of it exist, else refuse it', async () => {
    // Arrange
    const r = await rig();

    // Act
    const refused = await refusal(() => r.service.removeIdentitiesOf(shareId(5)));

    // Assert
    should(refused.refusal).equal('share_unknown');
  });

  it('should still remove the identities of a code that was forgotten', async () => {
    // Arrange
    const r = await rig({ members: membersDoc(storedMember(2, { viaShareId: shareId(5), keys: keysOf(1, 1) })) });

    // Act
    const answer = await r.service.removeIdentitiesOf(shareId(5));

    // Assert
    should(answer.removed).equal(1);
  });
});

describe('what the API accepts', () => {
  it('should refuse a single-use invite with no time limit, which the app cannot make', () => {
    // Arrange
    const request = { registryIds: [registryId(1)], member: { name: 'Bob' }, uses: { kind: 'single' } };

    // Act
    const parsed = RegistryShareMintRequestSchema.safeParse(request);

    // Assert
    should(parsed.success).be.false();
  });

  it('should still take a single-use invite with a time limit and a sharing code with a cap and none', () => {
    // Arrange / Act / Assert
    should(
      RegistryShareMintRequestSchema.safeParse({
        registryIds: [registryId(1)],
        member: { name: 'Bob' },
        expiresIn: '1h',
        uses: { kind: 'single' },
      }).success,
    ).be.true();
    should(
      RegistryShareMintRequestSchema.safeParse({
        registryIds: [registryId(1)],
        member: { name: 'Bob' },
        uses: { kind: 'multi', cap: 5 },
      }).success,
    ).be.true();
  });
});

describe('giving a place back', () => {
  it('should write the shares best-effort and never throw when the disk that just failed fails again', async () => {
    // Arrange
    const r = await rig();
    const { code } = await r.service.mint(multiNamed('Workshop', 5));
    const admitted = joinOf(r.service.admitJoin(code, T0));
    r.shares.failing = true;

    // Act
    const released = r.service.release(admitted);

    // Assert
    await should(released).be.fulfilled();
  });
});
