import { describe, it } from 'bun:test';
import should from 'should';
import type { StateFileDef, StatePort } from '@ferretry/kernel/contract';
import { documentStore, membersDamage } from '../../../daemon/adapters/state.ts';
import {
  EMPTY_SHARES_DOCUMENT,
  SharesDocumentSchema,
  type SharesDocument,
} from '../../../daemon/lib/registry-members/document.ts';
import { RegistryMemberService } from '../../../daemon/lib/registry-members/service.ts';
import {
  REGISTRY_SHARE_HISTORY_MAX,
  REGISTRY_SHARE_HISTORY_STORED_MAX,
} from '../../../contract/wire/registry-member.ts';
import {
  HOUR,
  T0,
  failure,
  iso,
  joinOf,
  keyId,
  multiFor,
  multiNamed,
  newKey,
  registryId,
  rig,
  sharesDoc,
  singleFor,
  singleNamed,
  storedShare,
} from './support.ts';

const settle = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 0));

const history = (count: number): NonNullable<ReturnType<typeof storedShare>['usedBy']> =>
  Array.from({ length: count }, (_, index) => ({
    clientName: `Browser ${String(index)}`,
    keyId: keyId(index + 1),
    at: iso(T0 - (count - index) * 1_000),
  }));

const multi = (usedBy: ReturnType<typeof history>, used = usedBy.length) =>
  storedShare(1, { uses: { kind: 'multi' }, used, usedBy });

describe('sol 2: the stored history bound is the same on write and read', () => {
  it('should read a share holding up to the previous bound and trim it to the latest 50', () => {
    // Arrange
    const full = history(REGISTRY_SHARE_HISTORY_STORED_MAX);

    // Act
    const parsed = SharesDocumentSchema.safeParse(sharesDoc(multi(full)));

    // Assert
    should(parsed.success).be.true();
    const kept = parsed.success ? (parsed.data.shares[0]?.usedBy ?? []) : [];
    should(kept).have.length(REGISTRY_SHARE_HISTORY_MAX);
    should(kept).eql(full.slice(-REGISTRY_SHARE_HISTORY_MAX));
  });

  it('should still refuse a history longer than the previous bound', () => {
    const parsed = SharesDocumentSchema.safeParse(sharesDoc(multi(history(REGISTRY_SHARE_HISTORY_STORED_MAX + 1))));
    should(parsed.success).be.false();
  });

  it('should keep the separate running total when it trims', () => {
    const parsed = SharesDocumentSchema.safeParse(sharesDoc(multi(history(51), 900)));
    should(parsed.success && parsed.data.shares[0]?.used).equal(900);
  });

  const file = { name: 'shares', path: 'shares.json', store: 'json', format: 1 } as unknown as StateFileDef;
  const stateWith = (value: unknown): { state: StatePort; written: unknown[] } => {
    const written: unknown[] = [];
    const state = {
      read: async () => ({ ok: true, value }),
      write: async (_file: StateFileDef, next: unknown) => {
        written.push(next);
      },
    } as unknown as StatePort;
    return { state, written };
  };

  it('should load, serve and write back a 51-exchange share through the real store, trimmed', async () => {
    // Arrange
    const { state, written } = stateWith(sharesDoc(multi(history(51))));
    const store = documentStore(state, file, SharesDocumentSchema, EMPTY_SHARES_DOCUMENT, membersDamage);
    const r = await rig();
    const service = new RegistryMemberService({ ...serviceDeps(r), shares: store });

    // Act
    await service.ready();
    const listed = await service.listShares();
    await store.write(await store.read());

    // Assert
    should(listed.shares[0]?.usedBy).have.length(REGISTRY_SHARE_HISTORY_MAX);
    should(listed.shares[0]?.used).equal(51);
    should((written[0] as SharesDocument).shares[0]?.usedBy).have.length(REGISTRY_SHARE_HISTORY_MAX);
  });

  it('should trim an over-long history in what it writes, not only in what it reads', async () => {
    const { state, written } = stateWith(undefined);
    const store = documentStore(state, file, SharesDocumentSchema, EMPTY_SHARES_DOCUMENT, membersDamage);

    await store.write(sharesDoc(multi(history(70))) as SharesDocument);

    should((written[0] as SharesDocument).shares[0]?.usedBy).have.length(REGISTRY_SHARE_HISTORY_MAX);
  });
});

/** The rig's own dependencies, so a test can swap one store for the real adapter. */
function serviceDeps(r: Awaited<ReturnType<typeof rig>>) {
  return (r.service as unknown as { deps: ConstructorParameters<typeof RegistryMemberService>[0] }).deps;
}

describe('sol 4: a share opens the browser guard only once its write succeeded', () => {
  it('should leave no interval behind when the mint write fails', async () => {
    // Arrange
    const r = await rig();
    r.shares.failing = true;

    // Act
    await failure(() => r.service.mint(multiFor('Workshop', 5)));
    r.clock.now = T0 + 1_000;

    // Assert
    should(r.service.window.live()).be.false();
    should(r.service.window.liveSince(T0)).be.false();
  });

  it('should open it before the link is returned, and not while the first write is still pending', async () => {
    // Arrange
    const r = await rig();
    const release = r.shares.hold();

    // Act
    const minting = r.service.mint(singleFor('Alice', [registryId(1)]));
    await settle();
    const whilePending = r.service.window.live();
    release();
    await minting;

    // Assert
    should(whilePending).be.false();
    should(r.service.window.live()).be.true();
  });

  it('should keep protecting a link already issued when a later End fails, and when a later mint fails', async () => {
    // Arrange
    const r = await rig();
    const first = await r.service.mint(multiFor('Workshop', 5));
    r.shares.failing = true;
    r.clock.now = T0 + 1_000;

    // Act
    await failure(() => r.service.endShare(first.share.shareId));
    await failure(() => r.service.mint(multiFor('Other', 5)));

    // Assert
    should(r.service.window.live()).be.true();
    should(r.service.window.liveSince(T0)).be.true();
  });
});

describe('opus N1: a failed join that overlaps a mint never switches off the new code', () => {
  it('should keep the new code protected when a release write is in flight while the owner mints', async () => {
    // Arrange
    const r = await rig();
    const old = await r.service.mint(multiNamed('Workshop', 10));
    await r.service.ready();
    const reservation = joinOf(r.service.admitJoin(old.code, T0));
    await r.service.flushed();
    const release = r.shares.hold();

    // Act
    const releasing = r.service.release(reservation);
    const minting = r.service.mint({ ...multiFor('Fresh', 5), expiresIn: '7d' });
    await settle();
    release();
    await Promise.all([releasing, minting]);
    r.clock.now = T0 + 2 * HOUR;

    // Assert
    const onDisk = r.shares.document.shares.filter(share => share.state === 'live');
    should(onDisk).have.length(2);
    should(r.service.window.liveSince(T0 + 1.5 * HOUR)).be.true();
    should(r.service.window.live()).be.true();
  });

  it('should write the release through the same queue as every other share write', async () => {
    // Arrange
    const r = await rig();
    const minted = await r.service.mint(multiNamed('Workshop', 10));
    const reservation = joinOf(r.service.admitJoin(minted.code, T0));
    await r.service.flushed();
    const release = r.shares.hold();
    const writes = r.shares.writes;

    // Act
    const first = r.service.release(reservation);
    const second = r.service.mint(multiFor('Other', 5));
    await settle();
    const duringHold = r.shares.writes - writes;
    release();
    await Promise.all([first, second]);

    // Assert: the mint's own write waits for the release's to finish
    should(duringHold).equal(1);
  });
});

describe('sol 5: Remove all keeps a member whose removal failed', () => {
  const sharing = async (count: number) => {
    const r = await rig();
    const minted = await r.service.mint(multiNamed('Workshop', 10));
    for (let n = 1; n <= count; n += 1) await r.service.commit(joinOf(r.service.admitJoin(minted.code, T0)), newKey(n));
    return { r, minted };
  };

  it('should keep a member whose removal write failed listed, so memory matches the disk', async () => {
    // Arrange
    const { r, minted } = await sharing(1);
    r.members.failing = true;

    // Act
    const answer = await r.service.removeIdentitiesOf(minted.share.shareId);
    const listed = (await r.service.listMembers()).members;

    // Assert
    should(answer.removed).equal(0);
    should(answer.failed).have.length(1);
    should(listed.map(member => member.memberId)).eql(r.members.document.members.map(member => member.memberId));
    should(listed).have.length(1);
  });

  it('should finish the removal when asked again after the disk recovers', async () => {
    // Arrange
    const { r, minted } = await sharing(2);
    r.members.failNext = 1;
    const first = await r.service.removeIdentitiesOf(minted.share.shareId);

    // Act
    const again = await r.service.removeIdentitiesOf(minted.share.shareId);

    // Assert
    should(first.failed).have.length(1);
    should(again).eql({ shareId: minted.share.shareId, removed: 1, failed: [] });
    should((await r.service.listMembers()).members).have.length(0);
    should(r.members.document.members).have.length(0);
  });

  it('should still remove a member alone the way it did: gone in memory at once, finished by asking again', async () => {
    // Arrange
    const { r } = await sharing(1);
    const only = (await r.service.listMembers()).members[0];
    r.members.failing = true;

    // Act
    await failure(() => r.service.revokeMember(only?.memberId ?? ''));

    // Assert
    should((await r.service.listMembers()).members).have.length(0);
  });
});

describe('sol 4 overlap: a failed mint is taken out by its id, whatever changed meanwhile', () => {
  const noExpiry = (label: string) => {
    const { expiresIn: _expiresIn, ...request } = multiFor(label, 5);
    return request;
  };

  const overlap = async () => {
    const r = await rig();
    const earlier = await r.service.mint(singleNamed('Alice'));
    await r.service.flushed();
    const release = r.shares.hold();
    r.shares.failNext = 1;
    const minting = failure(() => r.service.mint(noExpiry('Failed')));
    await settle();
    // A valid admission on the earlier share changes the document while the mint's write is pending.
    const reservation = joinOf(r.service.admitJoin(earlier.code, T0));
    release();
    await minting;
    await r.service.flushed();
    return { r, earlier, reservation };
  };

  it('should never let the failed share reach the disk when an admission overlaps it', async () => {
    // Act
    const { r, earlier } = await overlap();

    // Assert
    should(r.shares.history.some(written => written.includes('Failed'))).be.false();
    should(r.shares.document.shares.map(share => share.shareId)).eql([earlier.share.shareId]);
  });

  it('should keep the admission that overlapped, so unrelated shares are left as they were', async () => {
    // Act
    const { r, earlier } = await overlap();

    // Assert
    const kept = r.shares.document.shares.find(share => share.shareId === earlier.share.shareId);
    should(kept?.state).equal('spent');
  });

  it('should open no guard interval after a restart that reads the disk', async () => {
    // Arrange
    const { r } = await overlap();

    // Act
    const restarted = await rig({ shares: r.shares.document });
    restarted.clock.now = T0 + 2 * HOUR;

    // Assert
    should(restarted.service.window.live()).be.false();
    should(r.service.window.live()).be.false();
  });
});

describe('bulk removal authorization: a removal that is not on disk yet is still a removal', () => {
  const joined = async () => {
    const r = await rig();
    const minted = await r.service.mint(multiNamed('Workshop', 10));
    const member = await r.service.commit(joinOf(r.service.admitJoin(minted.code, T0)), newKey(1));
    return { r, minted, member };
  };

  it('should deny the member while the removal write is failing, yet keep them listed with a retry', async () => {
    // Arrange
    const { r, minted, member } = await joined();
    r.members.failing = true;

    // Act
    const answer = await r.service.removeIdentitiesOf(minted.share.shareId);

    // Assert
    should(answer.failed).have.length(1);
    should(r.service.accessNow(member.keyId)).be.undefined();
    should(await r.service.access(member.keyId)).be.undefined();
    should((await r.service.listMembers()).members.map(entry => entry.memberId)).eql([member.memberId]);
  });

  it('should already deny the member when the sessions are being closed', async () => {
    // Arrange
    const { r, minted, member } = await joined();
    r.members.failing = true;
    const seen: unknown[] = [];
    const sessions = serviceDeps(r).sessions;
    sessions.closeMember = async () => {
      seen.push(r.service.accessNow(member.keyId));
    };

    // Act
    await r.service.removeIdentitiesOf(minted.share.shareId);

    // Assert
    should(seen).eql([undefined]);
  });

  it('should not restore access on a second failed attempt, and finish the removal once the write works', async () => {
    // Arrange
    const { r, minted, member } = await joined();
    r.members.failing = true;
    await r.service.removeIdentitiesOf(minted.share.shareId);

    // Act
    const stillFailing = await r.service.removeIdentitiesOf(minted.share.shareId);
    const deniedBetween = r.service.accessNow(member.keyId);
    r.members.failing = false;
    const finished = await r.service.removeIdentitiesOf(minted.share.shareId);

    // Assert
    should(stillFailing.failed).have.length(1);
    should(deniedBetween).be.undefined();
    should(finished).eql({ shareId: minted.share.shareId, removed: 1, failed: [] });
    should(r.service.accessNow(member.keyId)).be.undefined();
    should(r.members.document.members).have.length(0);
    should((await r.service.listMembers()).members).have.length(0);
  });

  it('should deny the member whose removal failed and finish the other one', async () => {
    // Arrange
    const { r, minted, member } = await joined();
    const second = await r.service.commit(joinOf(r.service.admitJoin(minted.code, T0)), newKey(2));
    r.members.failNext = 1;

    // Act
    const answer = await r.service.removeIdentitiesOf(minted.share.shareId);

    // Assert
    should(answer.failed).have.length(1);
    should(answer.removed).equal(1);
    should(r.service.accessNow(member.keyId)).be.undefined();
    should(r.service.accessNow(second.keyId)).be.undefined();
    should((await r.service.listMembers()).members).have.length(1);
  });
});
