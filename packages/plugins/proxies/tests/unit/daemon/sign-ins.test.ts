import { describe, expect, test } from 'bun:test';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import {
  PROXIES_FILED,
  type ProxySignInBinding,
  type ProxiesFile,
  ProxiesFileSchema,
} from '../../../contract/index.ts';
import { ProxySignIns } from '../../../daemon/lib/sign-ins.ts';
import { GOOD } from '../support.ts';

const US1 = ['PROXY_POOL_US1_PASS', 'PROXY_POOL_US1_USER'] as SecretName[];

function world(initial: object = GOOD, elsewhere: ReadonlySet<string> = new Set()) {
  let file: ProxiesFile = ProxiesFileSchema.parse(initial);
  const vault = new FakeVault();
  const take = vault.takeBackNew.bind(vault);
  vault.takeBackNew = async name => (elsewhere.has(String(name)) ? 'kept' : await take(name));
  const folder = new MemoryStateFolder(() => 1_000);
  const state = folder.port([PROXIES_FILED]);
  const warned: string[] = [];
  let revision = 'revision-1';
  let request = 0;
  const binding = (name: string): ProxySignInBinding => ({
    revision,
    entry: file.pool[name] ?? { url: 'http://absent.test:8080' },
    request: '00000000-0000-4000-8000-' + String(++request).padStart(12, '0'),
  });
  const service = new ProxySignIns(
    { withFile: async (_def, run) => await run(structuredClone(file) as never, revision) },
    vault,
    state,
    { warn: line => void warned.push(line) },
  );
  const signIns = {
    file: (name: string, user: string, pass: string, target = binding(name)) => service.file(name, user, pass, target),
    sweep: () => service.sweep(),
  };
  const filed = async () => {
    const read = await state.read(PROXIES_FILED);
    return read.ok ? (read.value?.names ?? []) : 'damaged';
  };
  return {
    state,
    binding,
    vault,
    signIns,
    warned,
    filed,
    set: (next: object) => {
      file = ProxiesFileSchema.parse(next);
      revision += '+';
    },
    held: async () => (await vault.names()).map(one => String(one.name)).sort(),
  };
}

const without = (name: string) => ({
  ...GOOD,
  pool: Object.fromEntries(Object.entries(GOOD.pool).filter(([key]) => key !== name)),
  machine: { via: 'off', onDown: 'stop', scope: ['ferrets'] },
});

describe('credential lifecycle security regressions', () => {
  test('a Vault kept result stays tracked through sweep and rollback until a later deletion', async () => {
    const elsewhere = new Set(['PROXY_POOL_US1_USER']);
    const w = world(GOOD, elsewhere);
    await w.signIns.file('us1', 'a', 'b');
    w.set(without('us1'));
    await w.signIns.sweep();
    expect(await w.held()).toEqual(['PROXY_POOL_US1_USER']);
    expect(await w.filed()).toEqual(['PROXY_POOL_US1_USER']);
    elsewhere.clear();
    await w.signIns.sweep();
    expect(await w.held()).toEqual([]);
    expect(await w.filed()).toEqual([]);
  });

  test('rollback keeps a newly created credential referenced by another effective config', async () => {
    const w = world(GOOD, new Set(['PROXY_POOL_US1_USER']));
    w.vault.plant('PROXY_POOL_US1_PASS' as SecretName, 'owner-value');
    expect(await w.signIns.file('us1', 'a', 'b')).toMatchObject({ kind: 'refused' });
    expect(await w.held()).toEqual(US1.map(String));
    expect(await w.filed()).toContain('PROXY_POOL_US1_USER');
  });

  test('a tracked create without a committed value is finished by sweep and can file afresh', async () => {
    const w = world();
    const put = w.vault.putNew.bind(w.vault);
    w.vault.putNew = async () => {
      throw new Error('value did not commit');
    };
    expect(await w.signIns.file('us1', 'a', 'b')).toMatchObject({ status: 503 });
    expect(await w.held()).toEqual([]);
    w.set(without('us1'));
    await w.signIns.sweep();
    expect(await w.filed()).toEqual([]);
    w.vault.putNew = put;
    w.set(GOOD);
    expect(await w.signIns.file('us1', 'fresh-a', 'fresh-b')).toEqual({ kind: 'filed' });
  });
  test('a receipt belongs to one approved entry and revision, never just a caller-chosen request id', async () => {
    // Arrange
    const w = world();
    const binding = w.binding('us1');
    await w.state.update(PROXIES_FILED, () => ({
      names: [],
      receipts: [{ request: binding.request, proxy: 'another', revision: binding.revision }],
    }));
    // Act + Assert
    expect(await w.signIns.file('us1', 'a', 'b', binding)).toMatchObject({ code: 'proxy_changed' });
    expect(await w.held()).toEqual([]);
    expect(await w.signIns.file('us1', 'a', 'b', { ...w.binding('us1'), revision: 'stale' })).toMatchObject({
      code: 'proxy_changed',
    });
    expect(
      await w.signIns.file('us1', 'a', 'b', {
        ...w.binding('us1'),
        entry: { ...binding.entry, url: 'http://replacement.test:8080' },
      }),
    ).toMatchObject({ code: 'proxy_changed' });
  });

  test('a failed success-receipt write rolls back the pair, and failed tracking cleanup stays durable', async () => {
    // Arrange
    const w = world();
    const update = w.state.update.bind(w.state);
    let updates = 0;
    w.state.update = async (def, change, name) =>
      ++updates === 1 ? await update(def, change, name) : ({ ok: false, error: { kind: 'damaged' } } as never);
    // Act
    expect(await w.signIns.file('us1', 'a', 'b')).toMatchObject({ kind: 'refused', status: 503 });
    // Assert
    expect(await w.held()).toEqual([]);
    expect(await w.filed()).toEqual(US1.map(String));
    expect(w.warned).toContain('proxy sign-in rollback tracking could not be updated; retry is required');
    w.state.update = update;
    w.set(without('us1'));
    await w.signIns.sweep();
    expect(await w.filed()).toEqual([]);
  });

  test('tracking read failures refuse filing and leave cleanup for retry', async () => {
    // Arrange
    const w = world();
    w.state.read = async () => ({ ok: false, error: { kind: 'damaged' } }) as never;
    // Act + Assert
    expect(await w.signIns.file('us1', 'a', 'b')).toMatchObject({ kind: 'refused', status: 503 });
    await w.signIns.sweep();
    expect(w.warned).toContain('proxy sign-in cleanup tracking could not be read or saved; retry is required');
  });

  test('an absent effective file releases tracked names; an unavailable coordination port performs no writes', async () => {
    // Arrange
    const w = world();
    await w.signIns.file('us1', 'a', 'b');
    const absent = new ProxySignIns(
      { withFile: async (_def, run) => await run(undefined, 'absent') },
      w.vault,
      w.state,
      { warn: () => {} },
    );
    // Act + Assert
    await absent.sweep();
    expect(await w.held()).toEqual([]);
    const unavailable = new ProxySignIns({}, w.vault, w.state, { warn: () => {} });
    expect(await unavailable.file('us1', 'a', 'b', w.binding('us1'))).toMatchObject({ status: 503 });
    await unavailable.sweep();
  });

  test('a failed rollback keeps the unresolved name for removal and retry', async () => {
    // Arrange
    const w = world();
    w.vault.plant('PROXY_POOL_US1_PASS' as SecretName, 'owner-value');
    const take = w.vault.takeBackNew.bind(w.vault);
    w.vault.takeBackNew = async () => {
      throw new Error('temporarily unavailable');
    };
    // Act
    expect(await w.signIns.file('us1', 'carol', 'p1')).toMatchObject({ kind: 'refused' });
    expect(await w.filed()).toContain('PROXY_POOL_US1_USER');
    w.set(without('us1'));
    w.vault.takeBackNew = take;
    await w.signIns.sweep();
    // Assert
    expect(await w.held()).toEqual(['PROXY_POOL_US1_PASS']);
    expect(await w.filed()).toEqual([]);
  });

  test('a shared username/password reference stays tracked when its conflict rollback fails', async () => {
    // Arrange
    const w = world({
      ...GOOD,
      pool: {
        ...GOOD.pool,
        us1: { ...GOOD.pool.us1, password: GOOD.pool.us1.username },
      },
    });
    const take = w.vault.takeBackNew.bind(w.vault);
    w.vault.takeBackNew = async () => {
      throw new Error('temporarily unavailable');
    };
    // Act
    expect(await w.signIns.file('us1', 'carol', 'p1')).toMatchObject({ code: 'secret_exists' });
    // Assert
    expect(await w.held()).toEqual(['PROXY_POOL_US1_USER']);
    expect(await w.filed()).toEqual(['PROXY_POOL_US1_USER']);
    w.vault.takeBackNew = take;
    w.set(without('us1'));
    await w.signIns.sweep();
    expect(await w.held()).toEqual([]);
    expect(await w.filed()).toEqual([]);
  });

  test('a failed durable tracking update never reports a successful filing', async () => {
    // Arrange
    const w = world();
    w.state.update = async () => ({ ok: false, error: { kind: 'damaged' } }) as never;
    // Act
    const result = await w.signIns.file('us1', 'carol', 'p1').catch(() => ({ kind: 'refused' }));
    // Assert
    expect(result.kind).toBe('refused');
    expect(await w.held()).toEqual([]);
  });

  test('a fresh filing response never depends on whether the supplied values match the stored values', async () => {
    // Arrange
    const w = world();
    await w.signIns.file('us1', 'carol', 'p1');
    // Act
    const same = await w.signIns.file('us1', 'carol', 'p1');
    const different = await w.signIns.file('us1', 'somebody', 'something');
    // Assert
    expect(same).toEqual(different);
  });
});

describe('ProxySignIns: filing', () => {
  test('files the pair the entry names, records them as filed, and the same sign-in again is still filed', async () => {
    const w = world();
    const target = w.binding('us1');
    expect(await w.signIns.file('us1', 'carol', 'p1', target)).toEqual({ kind: 'filed' });
    expect(await w.held()).toEqual(US1.map(String));
    expect(await w.filed()).toEqual(US1.map(String));
    expect(await w.signIns.file('us1', 'different', 'ignored', target)).toEqual({ kind: 'filed' });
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
    w.vault.plant('PROXY_POOL_US1_PASS' as SecretName, 'owner-value');
    const outcome = await w.signIns.file('us1', 'carol', 'p1');
    expect(outcome).toMatchObject({ kind: 'refused', status: 409, code: 'secret_exists' });
    expect(await w.held()).toEqual(['PROXY_POOL_US1_PASS']);
    expect(await w.filed()).toEqual([]);
    // The owner's secret also survives a sweep: it was never ours.
    await w.signIns.sweep();
    expect(await w.held()).toEqual(['PROXY_POOL_US1_PASS']);
  });

  test('a store that fails half way takes back what it filed and says the failure', async () => {
    const w = world();
    const real = w.vault.putNew.bind(w.vault);
    w.vault.putNew = async (name, value) => {
      if (String(name) === 'PROXY_POOL_US1_PASS') throw new Error('store full');
      return await real(name, value);
    };
    expect(await w.signIns.file('us1', 'carol', 'p1')).toMatchObject({ kind: 'refused', status: 503 });
    expect(await w.held()).toEqual([]);
    expect(await w.filed()).toEqual(['PROXY_POOL_US1_PASS']); // a throwing create may have written before it failed
    w.set(without('us1'));
    await w.signIns.sweep();
    expect(await w.filed()).toEqual([]);
  });

  test('a vault without the create-only calls refuses with a sentence', async () => {
    const w = world();
    const bare = new ProxySignIns({}, {}, new MemoryStateFolder().port([PROXIES_FILED]), {
      warn: () => undefined,
    });
    expect(await bare.file('us1', 'a', 'b', w.binding('us1'))).toMatchObject({ kind: 'refused', status: 503 });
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
          username: '${secret:PROXY_POOL_US1_USER}',
          password: '${secret:PROXY_POOL_US1_PASS}',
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
          username: '${secret:PROXY_POOL_US1_USER}',
          password: '${secret:PROXY_POOL_US1_PASS}',
        },
      },
      machine: { via: 'off', onDown: 'stop', scope: ['ferrets'] },
    });
    await w.signIns.sweep();
    expect(await w.held()).toEqual(US1.map(String));
    expect(await w.filed()).toEqual(US1.map(String));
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
