import { describe, expect, test } from 'bun:test';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { PROXIES_FILED, type ProxiesFile, ProxiesFileSchema } from '../../../contract/index.ts';
import { ProxySignIns } from '../../../daemon/lib/sign-ins.ts';
import { GOOD } from '../support.ts';

const US1 = ['PROXY_US1_PASS', 'PROXY_US1_USER'] as SecretName[];

function world(initial: object = GOOD) {
  let file: ProxiesFile = ProxiesFileSchema.parse(initial);
  const vault = new FakeVault();
  const folder = new MemoryStateFolder(() => 1_000);
  const state = folder.port([PROXIES_FILED]);
  const warned: string[] = [];
  const signIns = new ProxySignIns(() => file.pool, vault, state, { warn: line => void warned.push(line) });
  const filed = async () => {
    const read = await state.read(PROXIES_FILED);
    return read.ok ? (read.value?.names ?? []) : 'damaged';
  };
  return {
    vault,
    signIns,
    warned,
    filed,
    set: (next: object) => {
      file = ProxiesFileSchema.parse(next);
    },
    held: async () => (await vault.names()).map(one => String(one.name)).sort(),
  };
}

const without = (name: string) => ({
  ...GOOD,
  pool: Object.fromEntries(Object.entries(GOOD.pool).filter(([key]) => key !== name)),
  machine: { via: 'off', onDown: 'stop', scope: ['ferrets'] },
});

describe('ProxySignIns: filing', () => {
  test('files the pair the entry names, records them as filed, and the same sign-in again is still filed', async () => {
    const w = world();
    expect(await w.signIns.file('us1', 'carol', 'p1')).toEqual({ kind: 'filed' });
    expect(await w.held()).toEqual(US1.map(String));
    expect(await w.filed()).toEqual(US1.map(String));
    expect(await w.signIns.file('us1', 'carol', 'p1')).toEqual({ kind: 'filed' });
  });

  test('a proxy that is not in effect (a held add, or a name that is not there) files nothing', async () => {
    const w = world(without('us1'));
    const outcome = await w.signIns.file('us1', 'carol', 'p1');
    expect(outcome).toMatchObject({ kind: 'refused', status: 404, code: 'not_in_effect' });
    expect(await w.held()).toEqual([]);
    expect(await w.signIns.file('constructor', 'a', 'b')).toMatchObject({ kind: 'refused', status: 404 });
  });

  test('a proxy that names no sign-in files nothing', async () => {
    const w = world();
    expect(await w.signIns.file('eu1', 'a', 'b')).toMatchObject({ kind: 'refused', status: 409, code: 'no_sign_in' });
  });

  test('a secret the owner already holds is never replaced, and what this call filed is taken back, never the owner’s', async () => {
    const w = world();
    w.vault.plant('PROXY_US1_PASS' as SecretName, 'owner-value');
    const outcome = await w.signIns.file('us1', 'carol', 'p1');
    expect(outcome).toMatchObject({ kind: 'refused', status: 409, code: 'secret_exists' });
    expect(outcome.kind === 'refused' && outcome.sentence).toContain('PROXY_US1_PASS');
    expect(await w.held()).toEqual(['PROXY_US1_PASS']);
    expect(await w.filed()).toEqual([]);
    // The owner's secret also survives a sweep: it was never ours.
    await w.signIns.sweep();
    expect(await w.held()).toEqual(['PROXY_US1_PASS']);
  });

  test('a store that fails half way takes back what it filed and says the failure', async () => {
    const w = world();
    const real = w.vault.putNew.bind(w.vault);
    w.vault.putNew = async (name, value) => {
      if (String(name) === 'PROXY_US1_PASS') throw new Error('store full');
      return await real(name, value);
    };
    await expect(w.signIns.file('us1', 'carol', 'p1')).rejects.toThrow('store full');
    expect(await w.held()).toEqual([]);
    expect(await w.filed()).toEqual([]);
  });

  test('a vault without the create-only calls refuses with a sentence', async () => {
    const w = world();
    const bare = new ProxySignIns(
      () => ProxiesFileSchema.parse(GOOD).pool,
      {},
      new MemoryStateFolder().port([PROXIES_FILED]),
      {
        warn: () => undefined,
      },
    );
    expect(await bare.file('us1', 'a', 'b')).toMatchObject({ kind: 'refused', status: 503 });
    expect(w.warned).toEqual([]);
  });
});

describe('ProxySignIns: taking back', () => {
  test('removing the proxy takes back its pair and forgets it; the others stay', async () => {
    const w = world();
    await w.signIns.file('us1', 'carol', 'p1');
    w.set(without('us1'));
    await w.signIns.sweep();
    expect(await w.held()).toEqual([]);
    expect(await w.filed()).toEqual([]);
  });

  test('a name an effective entry still names is kept, even if another entry went', async () => {
    const w = world({
      ...GOOD,
      pool: {
        ...GOOD.pool,
        us2: {
          url: 'http://two.example:8080',
          username: '${secret:PROXY_US1_USER}',
          password: '${secret:PROXY_US1_PASS}',
        },
      },
    });
    await w.signIns.file('us1', 'carol', 'p1');
    w.set({
      ...GOOD,
      pool: {
        ...without('us1').pool,
        us2: {
          url: 'http://two.example:8080',
          username: '${secret:PROXY_US1_USER}',
          password: '${secret:PROXY_US1_PASS}',
        },
      },
      machine: { via: 'off', onDown: 'stop', scope: ['ferrets'] },
    });
    await w.signIns.sweep();
    expect(await w.held()).toEqual(US1.map(String));
    expect(await w.filed()).toEqual(US1.map(String));
  });

  test('a proxy added back while a sweep runs keeps its secret: the effective file is read again at each delete', async () => {
    const w = world();
    await w.signIns.file('us1', 'carol', 'p1');
    w.set(without('us1'));
    const taking = w.vault.takeBackNew.bind(w.vault);
    let first = true;
    w.vault.takeBackNew = async name => {
      if (first) {
        first = false;
        // The owner confirmed the proxy again between two deletes.
        w.set(GOOD);
        return false;
      }
      return await taking(name);
    };
    await w.signIns.sweep();
    expect(await w.held()).toEqual(US1.map(String));
  });

  test('a delete that fails stays on the list and is tried at the next sweep, across removals', async () => {
    const w = world();
    await w.signIns.file('us1', 'carol', 'p1');
    w.set(without('us1'));
    const taking = w.vault.takeBackNew.bind(w.vault);
    w.vault.takeBackNew = async () => {
      throw new Error('store busy');
    };
    await w.signIns.sweep();
    expect(await w.filed()).toEqual(US1.map(String));
    expect(w.warned).toHaveLength(2);
    expect(w.warned.join('')).not.toContain('carol');
    w.vault.takeBackNew = taking;
    await w.signIns.sweep();
    expect(await w.held()).toEqual([]);
    expect(await w.filed()).toEqual([]);
  });

  test('a sweep with nothing filed does nothing', async () => {
    const w = world();
    await w.signIns.sweep();
    expect(await w.filed()).toEqual([]);
  });
});
