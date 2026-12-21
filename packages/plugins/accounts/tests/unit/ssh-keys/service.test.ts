import { describe, expect, test } from 'bun:test';
import { accountIndexProblems } from '../../../contract/routes/index.ts';
import { aHostKey, pasteable, sshWorld } from './world.ts';

const SERVER = 'deploy@box.example';

async function withKey(world = sshWorld()) {
  await world.directory.putAccount('DEPLOY', { label: 'Deploy box', kind: 'ssh-key' });
  const pasted = pasteable();
  const summary = await world.keys.putKey('DEPLOY', { privateKey: pasted.privateKey });
  return { world, pasted, summary };
}

const refusal = async (work: Promise<unknown>): Promise<string | undefined> =>
  ((await work.catch((error: unknown) => error)) as { refusal?: string }).refusal;

describe('the key', () => {
  test('a pasted key is sealed: the owner reads its public half, the index holds only the seal’s name, and only the vault opens it', async () => {
    const { world, pasted, summary } = await withKey();
    expect(summary.kind).toBe('ssh-key');
    expect(summary.ssh?.publicKey).toBe(pasted.made.publicKey);
    expect(summary.ssh?.fingerprint).toBe(pasted.made.fingerprint);
    const rested = JSON.stringify(world.index.accounts) + JSON.stringify(summary);
    expect(rested).not.toContain('FAKE-PRIVATE');
    expect(rested).not.toContain('xxxxxxxxxx');
    expect(await world.vault.sshPrivateKey('DEPLOY')).toContain('FAKE-PRIVATE');
    expect(world.changed).toHaveLength(1);
  });

  test('Make one makes an ed25519 key in the daemon, sealed, with its public half shown', async () => {
    const world = sshWorld();
    await world.directory.putAccount('MADE', { label: 'Made', kind: 'ssh-key' });
    const summary = await world.keys.putKey('MADE', { make: true });
    expect(summary.ssh?.publicKey.startsWith('ssh-ed25519 ')).toBe(true);
    expect(summary.ssh?.publicKey.endsWith(' ferretry-made')).toBe(true);
    const private_ = await world.vault.sshPrivateKey('MADE');
    expect(private_).toContain('BEGIN OPENSSH PRIVATE KEY');
    expect(JSON.stringify(summary)).not.toContain('BEGIN OPENSSH');
  });

  test('a key whose public half is no public key line is refused too', async () => {
    const world = sshWorld();
    await world.directory.putAccount('ODD', { label: 'Odd', kind: 'ssh-key' });
    expect(await refusal(world.keys.putKey('ODD', { privateKey: `FAKE-PRIVATE nonsense\n${'x'.repeat(50)}` }))).toBe(
      'invalid_change',
    );
    expect(await world.vault.sshPrivateKey('ODD')).toBeUndefined();
  });

  test('a server id that is already taken is drawn again', async () => {
    const world = sshWorld({ sameId: true });
    await world.directory.putAccount('DEPLOY', { label: 'Deploy', kind: 'ssh-key' });
    await world.keys.putKey('DEPLOY', { make: true });
    await world.keys.addServer('DEPLOY', 'u@one.example');
    const two = await world.keys.addServer('DEPLOY', 'u@two.example');
    expect(new Set(two.ssh?.servers.map(each => each.id)).size).toBe(2);
  });

  test('something that is not a usable private key is refused in words and seals nothing', async () => {
    const world = sshWorld();
    await world.directory.putAccount('BAD', { label: 'Bad', kind: 'ssh-key' });
    expect(await refusal(world.keys.putKey('BAD', { privateKey: 'not a key '.repeat(10) }))).toBe('invalid_change');
    expect(await world.vault.sshPrivateKey('BAD')).toBeUndefined();
  });

  test('only an SSH key account takes a key, and a replaced key stops the agent that held the old one and keeps the servers', async () => {
    const world = sshWorld();
    await world.directory.putAccount('LOGIN', { label: 'Plain login' });
    expect(await refusal(world.keys.putKey('LOGIN', { make: true }))).toBe('invalid_change');
    const { world: same } = await withKey(world);
    await same.keys.addServer('DEPLOY', SERVER);
    await same.keys.putKey('DEPLOY', { make: true });
    expect(same.changed).toHaveLength(3);
    expect((await same.directory.listAll()).accounts.find(each => each.id === 'DEPLOY')?.ssh?.servers).toHaveLength(1);
  });

  test('an archived account takes no key and opens none', async () => {
    const { world } = await withKey();
    await world.directory.archive('DEPLOY');
    expect(await refusal(world.keys.putKey('DEPLOY', { make: true }))).toBe('account_archived');
    expect(await refusal(world.vault.sshPrivateKey('DEPLOY'))).toBe('account_archived');
  });

  test('a seal an account has not sealed is not named: no key, no private key', async () => {
    const world = sshWorld();
    await world.directory.putAccount('EMPTY', { label: 'Empty', kind: 'ssh-key' });
    expect(await world.vault.sshPrivateKey('EMPTY')).toBeUndefined();
    expect(await world.vault.sshPrivateKey('NOPE')).toBeUndefined();
  });
});

describe('servers and their host keys', () => {
  test('a server is user@host[:port]; a bad one, a repeat and a server before the key are refused', async () => {
    const world = sshWorld();
    await world.directory.putAccount('DEPLOY', { label: 'Deploy', kind: 'ssh-key' });
    expect(await refusal(world.keys.addServer('DEPLOY', SERVER))).toBe('no_such_field');
    await world.keys.putKey('DEPLOY', { make: true });
    const added = await world.keys.addServer('DEPLOY', 'Deploy@Box.Example:2200');
    expect(added.ssh?.servers).toEqual([
      {
        id: 'ss_00000000',
        user: 'Deploy',
        host: 'box.example',
        port: 2200,
        target: 'Deploy@box.example:2200',
        pinned: [],
      },
    ]);
    expect(await refusal(world.keys.addServer('DEPLOY', 'Deploy@box.example:2200'))).toBe('invalid_change');
    expect(await refusal(world.keys.addServer('DEPLOY', 'nonsense'))).toBe('invalid_change');
  });

  test('an account keeps at most sixteen servers', async () => {
    const { world } = await withKey();
    for (let at = 0; at < 16; at += 1) await world.keys.addServer('DEPLOY', `u@h${String(at)}.example`);
    expect(await refusal(world.keys.addServer('DEPLOY', 'u@one-more.example'))).toBe('invalid_change');
  });

  test('looking at a server pins nothing; pinning takes the fingerprint the owner confirmed, and only that key', async () => {
    const shown = [aHostKey(), { ...aHostKey(), type: 'ecdsa-sha2-nistp256' }];
    const { world } = await withKey(sshWorld({ servers: { 'box.example': shown } }));
    const added = await world.keys.addServer('DEPLOY', SERVER);
    const id = added.ssh?.servers[0]?.id as string;
    const seen = await world.keys.lookAtHostKeys('DEPLOY', id as never);
    expect(seen.seen.map(key => key.fingerprint)).toEqual(shown.map(key => key.fingerprint));
    expect((await world.directory.listAll()).accounts[0]?.ssh?.servers[0]?.pinned).toEqual([]);
    const pinned = await world.keys.pinHostKey(
      'DEPLOY',
      id as never,
      (shown[0] as { fingerprint: string }).fingerprint,
    );
    expect(pinned.ssh?.servers[0]?.pinned).toEqual([
      { type: 'ssh-ed25519', fingerprint: (shown[0] as { fingerprint: string }).fingerprint },
    ]);
    const kept = (await world.directory.sshAccounts())[0]?.ssh.servers[0];
    expect(kept?.hostKeys).toEqual([shown[0] as never]);
    expect(kept?.pinnedAt).toBe('2026-12-21T09:00:00.000Z');
  });

  test('a server removed while its host key is being confirmed pins nothing', async () => {
    const hostKey = aHostKey();
    let remove: (() => Promise<unknown>) | undefined;
    const world = sshWorld({ servers: { 'box.example': [hostKey] }, onScan: async () => void (await remove?.()) });
    await world.directory.putAccount('DEPLOY', { label: 'Deploy', kind: 'ssh-key' });
    await world.keys.putKey('DEPLOY', { make: true });
    const id = (await world.keys.addServer('DEPLOY', 'u@box.example')).ssh?.servers[0]?.id as never;
    remove = async () => await world.keys.removeServer('DEPLOY', id);
    expect(await refusal(world.keys.pinHostKey('DEPLOY', id, hostKey.fingerprint))).toBe('no_such_field');
  });

  test('a server that now shows another key than the one confirmed pins nothing', async () => {
    const world = sshWorld({ servers: { 'box.example': [aHostKey()] } });
    await withKey(world);
    const id = (await world.keys.addServer('DEPLOY', SERVER)).ssh?.servers[0]?.id as string;
    const wanted = aHostKey().fingerprint;
    expect(await refusal(world.keys.pinHostKey('DEPLOY', id as never, wanted))).toBe('invalid_change');
    expect((await world.directory.sshAccounts())[0]?.ssh.servers[0]?.hostKeys).toBeUndefined();
  });

  test('a server that cannot be reached says why, and pinning a second key of one type replaces the first (a rotated key is a fresh yes)', async () => {
    const first = aHostKey();
    const second = aHostKey();
    const world = sshWorld({ servers: { 'box.example': [first] } });
    await withKey(world);
    const id = (await world.keys.addServer('DEPLOY', SERVER)).ssh?.servers[0]?.id as string;
    await world.keys.pinHostKey('DEPLOY', id as never, first.fingerprint);
    world.shown['box.example'] = [second];
    await world.keys.pinHostKey('DEPLOY', id as never, second.fingerprint);
    expect((await world.directory.sshAccounts())[0]?.ssh.servers[0]?.hostKeys).toEqual([second]);
    delete world.shown['box.example'];
    expect(await refusal(world.keys.lookAtHostKeys('DEPLOY', id as never))).toBe('invalid_change');
  });

  test('removing a server forgets it and its pins; a server that is not there is a refusal', async () => {
    const world = sshWorld({ servers: { 'box.example': [aHostKey()] } });
    await withKey(world);
    const id = (await world.keys.addServer('DEPLOY', SERVER)).ssh?.servers[0]?.id as string;
    expect((await world.keys.removeServer('DEPLOY', id as never)).ssh?.servers).toEqual([]);
    expect(await refusal(world.keys.removeServer('DEPLOY', id as never))).toBe('no_such_field');
    expect(await refusal(world.keys.lookAtHostKeys('DEPLOY', 'ss_ffffffff'))).toBe('no_such_field');
    expect(await refusal(world.keys.pinHostKey('DEPLOY', 'ss_ffffffff', aHostKey().fingerprint))).toBe('no_such_field');
  });
});

describe('the store’s own rules', () => {
  test('an inherited website sign-in on an SSH key cannot be edited into a rule', async () => {
    const { world } = await withKey();
    const document = world.index.accounts;
    const account = document.accounts.DEPLOY;
    if (account === undefined) throw new Error('missing fixture account');
    const id = 'si_0000000000000001';
    world.index.document = {
      ...document,
      signIns: {
        [id]: {
          account: account.key,
          place: { kind: 'site', domains: ['box.example'], match: [] },
          createdAt: account.createdAt,
          updatedAt: account.updatedAt,
        },
      },
    };
    expect(await refusal(world.directory.putSignIn(id, { recipe: 'sign in' }))).toBe('invalid_change');
  });

  test('an SSH key account cannot receive a website sign-in or its automatic rule', async () => {
    const { world } = await withKey();
    expect(
      await refusal(
        world.directory.addSignIn('DEPLOY', { place: { kind: 'site', domains: ['box.example'], match: [] } }),
      ),
    ).toBe('invalid_change');
    expect((await world.directory.listAll()).signIns).toEqual([]);
  });

  test('a key’s seal is the account’s own: an index that points one account at another’s seal is damaged', async () => {
    const { world } = await withKey();
    const [handle, account] = Object.entries(world.index.accounts.accounts)[0] as [string, never];
    const ssh = (account as { ssh: { seal: string } }).ssh;
    const stolen = {
      ...world.index.accounts.accounts,
      [handle]: { ...(account as object), ssh: { ...ssh, seal: 'LFFFFFFFFFFFFFFFFFFFFFFFF_SSH_AAAAAAAA' } },
    };
    const problems = accountIndexProblems({ accounts: stolen as never, signIns: {} });
    expect(problems.map(each => each.message)).toContain(`${handle}'s SSH key is not its own seal`);
  });

  test('a merge that would drop the key is refused', async () => {
    const { world } = await withKey();
    await world.directory.putAccount('OTHER', { label: 'Other' });
    expect(await refusal(world.directory.merge('OTHER', 'DEPLOY'))).toBe('merge_refused');
  });
});
