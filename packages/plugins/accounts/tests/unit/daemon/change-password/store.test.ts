import { describe, it } from 'bun:test';
import should from 'should';
import { accountIndexProblems, sealedNamesOf } from '../../../../contract/routes/index.ts';
import { maskRoleOf } from '../../../../daemon/lib/account-vault.ts';
import { CountingSealed, daemonOver, MemoryLoginIndex } from '../support.ts';

/**
 * W4-1b, the store half: a NEW password is sealed beside the current one as pending and changes nothing a sign-in reads; it
 * becomes current only on `promotePending` (the old one to history, never deleted); a sweep keeps the pending seal; the owner's view
 * says when and where, never what.
 */
function world() {
  const index = new MemoryLoginIndex();
  const sealed = new CountingSealed();
  let key = 0;
  let name = 0;
  const daemon = daemonOver(index, sealed, {
    newKey: () => `L${(++key).toString(16).toUpperCase().padStart(24, '0')}`,
    newSealedName: (accountKey, role) =>
      `${accountKey}_${role.toUpperCase()}_${(++name).toString(16).toUpperCase().padStart(8, '0')}`,
    newSignInId: () => 'si_0000000000000001',
  });
  const entries = async () => Object.keys((await sealed.read())?.entries ?? {});
  return { index, sealed, entries, ...daemon };
}

const account = async (w: ReturnType<typeof world>) => {
  await w.directory.putAccount('GITHUB', { label: 'GitHub', username: 'octo', password: 'old-password-1' });
  return w.index.accounts.accounts.GITHUB as NonNullable<(typeof w.index.accounts.accounts)[string]>;
};

describe('a pending password', () => {
  it('should be sealed beside the current one and change what every sign-in reads by nothing', async () => {
    const w = world();
    const before = await account(w);
    await w.directory.beginPending('GITHUB', 'github.com', 'brand-new-password-9');
    const after = w.index.accounts.accounts.GITHUB;
    should(after?.seals.password).equal(before.seals.password);
    should(after?.pendingPassword?.host).equal('github.com');
    should(after?.pendingPassword?.seal).not.equal(before.seals.password);
    should(await w.vault.fill('GITHUB', 'password', 0)).equal('old-password-1');
    should(await w.vault.passwordFor('GITHUB', 'pending')).equal('brand-new-password-9');
    should(await w.vault.passwordFor('GITHUB', 'current')).equal('old-password-1');
    should(await w.vault.usernameFor('GITHUB')).equal('octo');
  });

  it('should be named by the sweep and claimed by the index, so a sweep keeps it and nothing else is orphaned', async () => {
    const w = world();
    await account(w);
    await w.directory.beginPending('GITHUB', 'github.com', 'brand-new-password-9');
    const record = w.index.accounts.accounts.GITHUB;
    if (record === undefined) throw new Error('no account');
    should(sealedNamesOf(record)).containEql(record.pendingPassword?.seal as string);
    should(accountIndexProblems(w.index.accounts)).eql([]);
    should(new Set(await w.entries())).eql(new Set(sealedNamesOf(record)));
  });

  it('should refuse replacement of an unresolved pending password and preserve its seal', async () => {
    const w = world();
    await account(w);
    await w.directory.beginPending('GITHUB', 'github.com', 'first-pending-pw-1');
    const first = w.index.accounts.accounts.GITHUB?.pendingPassword?.seal;
    should(await w.directory.beginPending('GITHUB', 'github.com', 'second-pending-pw-2').catch(() => 'refused')).equal(
      'refused',
    );
    const second = w.index.accounts.accounts.GITHUB?.pendingPassword?.seal;
    should(second).equal(first);
    should(await w.entries()).containEql(first as string);
    should(await w.vault.passwordFor('GITHUB', 'pending')).equal('first-pending-pw-1');
  });

  it('should be masked under a generic name that holds no account handle', async () => {
    const w = world();
    await account(w);
    await w.directory.beginPending('GITHUB', 'github.com', 'brand-new-password-9');
    const record = w.index.accounts.accounts.GITHUB;
    if (record === undefined) throw new Error('no account');
    should(maskRoleOf(record, record.pendingPassword?.seal as string)).equal('pending');
    const masked = await w.vault.values();
    const names = [...masked.keys()].filter(name => masked.get(name) === 'brand-new-password-9');
    should(names).have.length(1);
    should(names[0]).match(/^login:pending:[0-9a-f]{12}$/u);
    should(names[0]).not.match(/GITHUB/u);
  });

  it('should tell the owner when and where, never what', async () => {
    const w = world();
    await account(w);
    await w.directory.beginPending('GITHUB', 'github.com', 'brand-new-password-9');
    const listed = (await w.directory.list()).accounts.find(each => each.id === 'GITHUB');
    should(listed?.pendingChange).eql({ startedAt: '2026-10-31T09:00:00.000Z', host: 'github.com' });
    should(JSON.stringify(listed)).not.match(/brand-new-password-9|old-password-1/u);
  });

  it('should become the current password only on promote, with the old one kept in history', async () => {
    const w = world();
    const before = await account(w);
    await w.directory.beginPending('GITHUB', 'github.com', 'brand-new-password-9');
    const pending = w.index.accounts.accounts.GITHUB?.pendingPassword?.seal;
    should(await w.directory.promotePending('GITHUB')).be.true();
    const record = w.index.accounts.accounts.GITHUB;
    should(record?.seals.password).equal(pending);
    should(record?.pendingPassword).be.undefined();
    should(record?.history?.map(old => old.seal)).eql([before.seals.password]);
    should(await w.vault.fill('GITHUB', 'password', 0)).equal('brand-new-password-9');
    should(await w.entries()).containEql(before.seals.password as string);
    should(accountIndexProblems(w.index.accounts)).eql([]);
    should(await w.directory.promotePending('GITHUB')).be.false();
  });

  it('should leave the current password alone and sweep the pending seal when it is forgotten', async () => {
    const w = world();
    const before = await account(w);
    await w.directory.beginPending('GITHUB', 'github.com', 'brand-new-password-9');
    const pending = w.index.accounts.accounts.GITHUB?.pendingPassword?.seal as string;
    should(await w.directory.discardPending('GITHUB')).be.true();
    should(w.index.accounts.accounts.GITHUB?.seals.password).equal(before.seals.password);
    should(w.index.accounts.accounts.GITHUB?.pendingPassword).be.undefined();
    should(await w.entries()).not.containEql(pending);
    should(await w.directory.discardPending('GITHUB')).be.false();
  });

  it('should refuse an archived account and an unknown one, typing nothing', async () => {
    const w = world();
    await account(w);
    await w.directory.archive('GITHUB');
    should(await w.directory.beginPending('GITHUB', 'github.com', 'pw-for-archived-1').catch(() => 'refused')).equal(
      'refused',
    );
    should(await w.vault.passwordFor('GITHUB', 'current').catch(() => 'refused')).equal('refused');
    should(await w.directory.beginPending('NOPE', 'github.com', 'pw-for-nobody-1').catch(() => 'refused')).equal(
      'refused',
    );
    should(await w.vault.passwordFor('NOPE', 'pending')).be.undefined();
  });

  it('should record and forget where the site changes a password', async () => {
    const w = world();
    await account(w);
    await w.directory.setChangeUrl('GITHUB', 'https://github.com/settings/security');
    should((await w.directory.list()).accounts.find(each => each.id === 'GITHUB')?.changeUrl).equal(
      'https://github.com/settings/security',
    );
    await w.directory.setChangeUrl('GITHUB', null);
    should(w.index.accounts.accounts.GITHUB?.changeUrl).be.undefined();
  });
});

it('protects unresolved pending passwords on both sides of a merge', async () => {
  for (const pending of ['GITHUB', 'OTHER']) {
    const w = world();
    await account(w);
    await w.directory.putAccount('OTHER', { label: 'Other' });
    await w.directory.beginPending(pending, 'github.com', 'unresolved-password-1');
    should(await w.directory.merge('GITHUB', 'OTHER').catch(() => 'refused')).equal('refused');
    should(await w.vault.passwordFor(pending, 'pending')).equal('unresolved-password-1');
  }
});

describe('a verification holds its exact pending seal', () => {
  it('releases a staged hold when writing its index fails, so a later change can run', async () => {
    const w = world();
    const before = await account(w);
    const write = w.index.write.bind(w.index);
    w.index.write = async () => {
      throw new Error('index write failed');
    };
    should(
      await w.directory
        .beginPending('GITHUB', 'github.com', 'pending-password-1', before.key, true)
        .catch(() => 'refused'),
    ).equal('refused');
    w.index.write = write;
    const seal = await w.directory.beginPending('GITHUB', 'github.com', 'pending-password-2', before.key, true);
    should(await w.directory.promotePending('GITHUB')).be.false();
    should(await w.directory.promotePending('GITHUB', seal)).be.true();
    should(await w.directory.beginPending('GITHUB', 'github.com', 'pending-password-3').catch(() => 'refused')).equal(
      'refused',
    );
    w.directory.releasePending('GITHUB', seal);
    await w.directory.beginPending('GITHUB', 'github.com', 'pending-password-3');
    should(await w.directory.discardPending('GITHUB')).be.true();
  });
  it('holds a machine-created pending seal before the next store turn can settle it', async () => {
    for (const settlement of ['promote', 'discard'] as const) {
      const w = world();
      const before = await account(w);
      const begun = w.directory.beginPending('GITHUB', 'github.com', 'pending-password-1', before.key, true);
      const settled =
        settlement === 'promote' ? w.directory.promotePending('GITHUB') : w.directory.discardPending('GITHUB');
      const seal = await begun;
      should(await settled).be.false();
      should(await w.vault.passwordFor('GITHUB', 'current')).equal('old-password-1');
      should(await w.vault.passwordFor('GITHUB', 'pending')).equal('pending-password-1');
      w.directory.releasePending('GITHUB', seal);
      should(
        await (settlement === 'promote' ? w.directory.promotePending('GITHUB') : w.directory.discardPending('GITHUB')),
      ).be.true();
    }
  });

  it('blocks discard and owner promotion until the run releases its seal', async () => {
    const w = world();
    const before = await account(w);
    const seal = await w.directory.beginPending('GITHUB', 'github.com', 'pending-password-1');
    should(await w.directory.holdPending('GITHUB', 'wrong-seal')).be.false();
    should(await w.directory.holdPending('GITHUB', seal)).be.true();
    should(await w.directory.holdPending('GITHUB', seal)).be.false();
    should(await w.directory.discardPending('GITHUB')).be.false();
    should(await w.directory.promotePending('GITHUB')).be.false();
    should(await w.directory.promotePending('GITHUB', 'wrong-seal')).be.false();
    w.directory.releasePending('GITHUB', 'wrong-seal');
    should(await w.directory.discardPending('GITHUB')).be.false();
    should(await w.directory.promotePending('GITHUB', seal)).be.true();
    w.directory.releasePending('GITHUB', seal);
    should(w.index.accounts.accounts.GITHUB?.history?.map(old => old.seal)).eql([before.seals.password]);
  });
  it('refuses destructive edits while a pending password is unresolved', async () => {
    const w = world();
    await account(w);
    await w.directory.beginPending('GITHUB', 'github.com', 'pending-password-1');
    should(await w.directory.putAccount('GITHUB', { username: 'another-person' }).catch(() => 'refused')).equal(
      'refused',
    );
    should(await w.directory.putAccount('GITHUB', { password: 'replacement-password' }).catch(() => 'refused')).equal(
      'refused',
    );
    should(await w.directory.archive('GITHUB').catch(() => 'refused')).equal('refused');
    should(await w.vault.passwordFor('GITHUB', 'current')).equal('old-password-1');
  });
});

it('does not create a pending password on a replacement account with the same handle', async () => {
  const w = world();
  await account(w);
  should(
    await w.directory
      .beginPending('GITHUB', 'github.com', 'pending-password-1', 'wrong-immutable-key')
      .catch(() => 'refused'),
  ).equal('refused');
  should(w.index.accounts.accounts.GITHUB?.pendingPassword).be.undefined();
});
