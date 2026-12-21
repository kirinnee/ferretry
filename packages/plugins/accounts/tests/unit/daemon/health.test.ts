import { describe, expect, it } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { ferret, fixedClock, testHost } from '@ferretry/kernel/testing';
import { AccountsHealthSchema, AccountHealthSchema } from '../../../contract/routes/health.ts';
import { AccountDirectory, AccountVault, LoginStoreLock, narrowAccountVault } from '../../../daemon/lib/accounts.ts';
import { narrowAccountHealth } from '../../../daemon/lib/health.ts';
import accounts from '../../../daemon/index.ts';
import { NamedSealedDocuments } from '../../integration/daemon/support.ts';
import { FakeSecretCipher, MemoryLoginIndex, MemorySecretDocuments, plantSeed } from './support.ts';

async function world() {
  const index = new MemoryLoginIndex();
  const sealed = new MemorySecretDocuments();
  const cipher = new FakeSecretCipher();
  const vault = new AccountVault(index, sealed, cipher);
  const lock = new LoginStoreLock();
  let now = '2026-01-01T00:00:00.000Z';
  const clock = { now: () => now as Instant };
  let reads = 0;
  let comparisons = 0;
  let yields = 0;
  let generation = '';
  const health = narrowAccountHealth(
    index,
    {
      sealed,
      cipher: {
        ...cipher,
        algorithm: cipher.algorithm,
        seal: cipher.seal.bind(cipher),
        openAll: async entries => {
          reads++;
          return await cipher.openAll(entries);
        },
      },
      identity: async () => JSON.stringify(await sealed.read()) + generation,
    },
    {
      sameValue: async (left, right) => {
        comparisons++;
        return await narrowAccountVault(vault).seals.sameValue(left, right);
      },
    },
    clock,
    lock,
    async () => {
      yields++;
    },
  );
  const directory = new AccountDirectory(index, sealed, cipher, clock, {
    lock,
    seals: narrowAccountVault(vault).seals,
  });
  return {
    index,
    sealed,
    directory,
    health,
    stats: () => ({ reads, comparisons, yields }),
    time: (at: string) => {
      now = at;
    },
    changeIdentity: () => {
      generation += 'x';
    },
  };
}

describe('owner account health holder', () => {
  it('answers no values, and groups equal passwords through the seal port irrespective of usernames', async () => {
    const w = await world();
    await w.directory.putAccount('A', { label: 'A', username: 'alice', password: 'password' });
    await w.directory.putAccount('B', { label: 'B', username: 'bob', password: 'password' });
    await w.directory.putAccount('C', { label: 'C', password: 'Different!Password-99' });
    const result = AccountsHealthSchema.parse(await w.health.read());
    expect(result.accounts.A).toEqual({ reused: ['B'], strength: 'weak', old: false, twoFactorAvailable: false });
    expect(result.accounts.B?.reused).toEqual(['A']);
    expect(result.accounts.C?.reused).toEqual([]);
    expect(result.accounts.C?.strength).toBe('good');
    expect(w.stats().comparisons).toBeGreaterThan(0);
    expect(Object.keys(w.health)).toEqual(['read']);
    expect(JSON.stringify(result)).not.toMatch(/password|Different!|username|password|hash|length|prefix|seal/u);
    expect(AccountHealthSchema.safeParse({ ...result.accounts.A, value: 'hidden' }).success).toBe(false);
  });

  it('scores short, common, fair and good examples only inside the holder', async () => {
    const w = await world();
    for (const [id, password] of [
      ['SHORT', 'Ab1!'],
      ['COMMON', 'PASSWORD'],
      ['FAIR', 'Abcde12345!'],
      ['LONG', 'longlowercaseonlypassword'],
      ['GOOD', 'Violet!Harbor-7923'],
    ] as const)
      await w.directory.putAccount(id, { label: id, password });
    const result = await w.health.read();
    expect(
      Object.values(result.accounts)
        .map(each => each.strength)
        .sort(),
    ).toEqual(['fair', 'fair', 'good', 'weak', 'weak']);
  });

  it('reuses cached buckets and comparisons, invalidates on password changes, and drops deleted seals', async () => {
    const w = await world();
    await w.directory.putAccount('A', { label: 'A', password: 'original-pass' });
    await w.directory.putAccount('B', { label: 'B', password: 'original-pass' });
    await w.health.read();
    const stats = w.stats();
    await w.health.read();
    expect(w.stats()).toEqual(stats);
    await w.directory.putAccount('B', { password: 'NEW-Synthetic!Password22' });
    expect((await w.health.read()).accounts.A?.reused).toEqual([]);
    expect((await w.health.read()).accounts.B?.strength).toBe('good');
    await w.directory.removeAccount('B');
    expect(Object.keys((await w.health.read()).accounts)).toEqual(['A']);
    w.changeIdentity();
    const before = w.stats().reads;
    await w.health.read();
    expect(w.stats().reads).toBe(before + 1);
  });

  it('prunes caches even when the store identity stays the same and excludes accounts without passwords', async () => {
    const w = await world();
    expect(await w.health.read()).toEqual({ v: 1, accounts: {} });
    await w.directory.putAccount('A', { label: 'A', password: 'not-common-password' });
    await w.directory.putAccount('EMPTY', { label: 'Empty' });
    await w.health.read();
    const original = w.index.accounts;
    await w.index.write({ ...original, accounts: {} });
    expect(await w.health.read()).toEqual({ v: 1, accounts: {} });
    await w.index.write(original);
    const before = w.stats().reads;
    expect(Object.keys((await w.health.read()).accounts)).toEqual(['A']);
    expect(w.stats().reads).toBe(before + 1);
  });

  it('refreshes age from the clock and record date without opening passwords again', async () => {
    const w = await world();
    await w.directory.putAccount('A', { label: 'A', password: 'safe-for-test-only' });
    w.time('2027-01-01T00:00:00.000Z');
    expect((await w.health.read()).accounts.A?.old).toBe(false);
    w.time('2027-01-01T00:00:00.001Z');
    expect((await w.health.read()).accounts.A?.old).toBe(true);
    await w.directory.putAccount('A', { label: 'New label' });
    expect((await w.health.read()).accounts.A?.old).toBe(false);
  });

  it('offers 2FA only for bundled hosts or real subdomains, with no existing key', async () => {
    const w = await world();
    for (const [id, host] of [
      ['A', 'github.com'],
      ['B', 'login.github.com'],
      ['C', 'github.com.evil.test'],
      ['D', 'unknown.test'],
      ['E', 'notgithub.com'],
    ] as const) {
      await w.directory.putAccount(id, { label: id, password: 'test-only-password' });
      await w.directory.addSignIn(id, { place: { kind: 'site', domains: [host], match: [] } });
    }
    await w.directory.addSignIn('D', { place: { kind: 'terminal', tool: 'sudo', host: 'my-box' } });
    let result = await w.health.read();
    expect(
      Object.entries(result.accounts)
        .filter(([, h]) => h.twoFactorAvailable)
        .map(([id]) => id),
    ).toEqual(['A', 'B']);
    await plantSeed(w.directory, 'A', 'JBSWY3DPEHPK3PXP');
    await w.directory.addFactor('B', { kind: 'sms', label: 'Phone', endsWith: '0100' });
    result = await w.health.read();
    expect(Object.values(result.accounts).some(h => h.twoFactorAvailable)).toBe(false);
  });

  it('refuses missing and unopenable seals instead of calling them healthy', async () => {
    const w = await world();
    await w.directory.putAccount('A', { label: 'A', password: 'test-only-password' });
    const saved = await w.sealed.read();
    await w.sealed.write({ ...saved!, entries: {} });
    await expect(w.health.read()).rejects.toThrow('missing');
    const absent = narrowAccountHealth(
      w.index,
      {
        sealed: { read: async () => undefined, write: async () => {} },
        cipher: new FakeSecretCipher(),
        identity: async () => '',
      },
      { sameValue: async () => false },
      { now: () => '2026-01-01T00:00:00Z' as Instant },
      new LoginStoreLock(),
      async () => undefined,
    );
    await expect(absent.read()).rejects.toThrow('missing');
    await w.sealed.write(saved!);
    const broken = narrowAccountHealth(
      w.index,
      {
        sealed: w.sealed,
        cipher: { algorithm: 'fake', seal: async () => ({ iv: '', ciphertext: '' }), openAll: async () => new Map() },
        identity: async () => '',
      },
      { sameValue: async () => false },
      { now: () => '2026-01-01T00:00:00Z' as Instant },
      new LoginStoreLock(),
      async () => undefined,
    );
    await expect(broken.read()).rejects.toThrow('could not be opened');
  });

  it('yields during pair comparisons even below 200 accounts', async () => {
    const w = await world();
    for (let i = 0; i < 22; i++)
      await w.directory.putAccount(`A${i}`, { label: 'Synthetic', password: `unique-fixture-${i}` });
    await w.health.read();
    expect(w.stats().comparisons).toBe(231);
    expect(w.stats().yields).toBeGreaterThan(0);
  });

  it('yields throughout a large account walk and comparisons', async () => {
    const w = await world();
    await w.directory.putAccount('A', { label: 'A', password: 'only-test-value' });
    const one = w.index.accounts.accounts.A!;
    await w.index.write({
      format: 1,
      accounts: Object.fromEntries(
        Array.from({ length: 201 }, (_, n) => [`A${n}`, { ...one, key: `L${String(n).padStart(24, '0')}` }]),
      ),
      signIns: {},
    });
    expect(Object.keys((await w.health.read()).accounts)).toHaveLength(201);
    expect(w.stats().yields).toBeGreaterThan(0);
  });
});

it('mounts owner health, refuses ferrets, and invalidates the production cache after replacement', async () => {
  const clock = fixedClock();
  const sleep = clock.sleep.bind(clock);
  let yields = 0;
  clock.sleep = async (delay, signal) => {
    yields++;
    await sleep(delay, signal);
  };
  const h = await testHost({
    clock,
    plugins: [accounts],
    fakes: {
      gate: { audit: async () => undefined },
      vault: new FakeVault(),
      asks: new StubAsksV2Store().view('accounts'),
      sealed: new NamedSealedDocuments(),
    },
  });
  try {
    const denied = await h.request('GET', '/v1/accounts/health', { as: ferret('F1') });
    expect(denied.status).toBe(403);
    for (const id of ['A', 'B'])
      expect(
        (await h.request('PUT', `/v1/accounts/${id}`, { body: { label: id, password: 'Synthetic!Password-12' } }))
          .status,
      ).toBe(200);
    const read = await h.request('GET', '/v1/accounts/health');
    expect(read.status).toBe(200);
    expect(AccountsHealthSchema.parse(read.json()).accounts.A?.reused).toEqual(['B']);
    await h.request('PUT', '/v1/accounts/B', { body: { password: 'replacement-pass' } });
    expect(
      AccountsHealthSchema.parse((await h.request('GET', '/v1/accounts/health')).json()).accounts.A?.reused,
    ).toEqual([]);
    for (let i = 0; i < 22; i++)
      await h.request('PUT', `/v1/accounts/U${i}`, { body: { label: 'Synthetic', password: `unique-fixture-${i}` } });
    const large = await h.request('GET', '/v1/accounts/health');
    expect(large.status).toBe(200);
    expect(yields).toBeGreaterThan(0);
  } finally {
    await h.stop();
  }
});
