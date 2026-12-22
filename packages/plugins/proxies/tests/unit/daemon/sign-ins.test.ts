import { expect, test } from 'bun:test';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { SecretName } from '@ferretry/core-vault/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import {
  PROXY_FILINGS,
  type ProxiesFile,
  ProxiesFileSchema,
  type ProxySignInBinding,
} from '../../../contract/index.ts';
import { ProxySignIns } from '../../../daemon/lib/sign-ins.ts';
import { GOOD } from '../support.ts';
function world() {
  let file: ProxiesFile | undefined = ProxiesFileSchema.parse(GOOD),
    revision = 'revision-1';
  const vault = new FakeVault(),
    state = new MemoryStateFolder().port([PROXY_FILINGS]);
  const config = {
    withFile: async (_def: unknown, run: any) =>
      await run(file === undefined ? undefined : structuredClone(file), revision),
  };
  const service = new ProxySignIns(config, vault, state);
  const binding = (name = 'us1'): ProxySignInBinding => ({
    revision,
    entry: file?.pool[name] ?? { url: 'http://absent.test:8080' },
    request: '00000000-0000-4000-8000-000000000001',
  });
  return {
    service,
    vault,
    state,
    config,
    binding,
    set: (next?: object) => {
      file = next === undefined ? undefined : ProxiesFileSchema.parse(next);
      revision += '+';
    },
    held: async () => (await vault.names()).map(one => String(one.name)).sort(),
  };
}
test('filing is bound to the exact approved revision and full entry, including reused names', async () => {
  const w = world(),
    target = w.binding();
  for (const name of ['missing', 'constructor'])
    expect(await w.service.file(name, 'a', 'b', target)).toMatchObject({ status: 404 });
  expect(await w.service.file('us1', 'a', 'b', { ...target, revision: 'stale' })).toMatchObject({
    code: 'proxy_changed',
  });
  expect(
    await w.service.file('us1', 'a', 'b', {
      ...target,
      entry: { ...target.entry, url: 'http://replacement.test:8080' },
    }),
  ).toMatchObject({ code: 'proxy_changed' });
  expect(await w.service.file('eu1', 'a', 'b', w.binding('eu1'))).toMatchObject({ code: 'no_sign_in' });
  w.set();
  expect(await w.service.file('us1', 'a', 'b', target)).toMatchObject({ status: 404 });
  expect(await w.held()).toEqual([]);
});
test('same filing replays different input without comparison; an owner rotation is never acknowledged', async () => {
  const w = world(),
    target = w.binding();
  expect(await w.service.file('us1', 'first', 'first-pass', target)).toEqual({ kind: 'filed' });
  expect(await w.service.file('us1', 'changed', 'changed-pass', target)).toEqual({ kind: 'filed' });
  w.vault.plant('PROXY_POOL_US1_USER' as SecretName, 'owner-rotation');
  expect(await w.service.file('us1', 'first', 'first-pass', target)).toMatchObject({ code: 'secret_exists' });
});
test('a partial pair stays; same request finishes with no delete or equality call', async () => {
  const w = world(),
    target = w.binding(),
    put = w.vault.putNew.bind(w.vault);
  let fail = true;
  w.vault.putNew = async (name, value, receipt) => {
    if (fail && String(name).endsWith('_PASS')) throw Error('full');
    return await put(name, value, receipt);
  };
  w.vault.takeBackNew = async () => {
    throw Error('no deletion');
  };
  w.vault.filedSame = async () => {
    throw Error('no comparison');
  };
  expect(await w.service.file('us1', 'a', 'b', target)).toMatchObject({ status: 503 });
  expect(await w.held()).toEqual(['PROXY_POOL_US1_USER']);
  fail = false;
  expect(await w.service.file('us1', 'different', 'different-pass', target)).toEqual({ kind: 'filed' });
});
test('receipt failures refuse success and original request retries after recovery', async () => {
  const w = world(),
    target = w.binding(),
    read = w.state.read.bind(w.state),
    update = w.state.update.bind(w.state);
  w.state.read = async () => ({ ok: false, error: { kind: 'damaged' } }) as never;
  expect(await w.service.file('us1', 'a', 'b', target)).toMatchObject({ status: 503 });
  expect(await w.held()).toEqual([]);
  w.state.read = read;
  w.state.update = async () => ({ ok: false, error: { kind: 'damaged' } }) as never;
  expect(await w.service.file('us1', 'a', 'b', target)).toMatchObject({ status: 503 });
  w.state.update = update;
  expect(await w.service.file('us1', 'new-a', 'new-b', target)).toEqual({ kind: 'filed' });
});
test('a receipt cannot bind another entry; missing coordination refuses writes', async () => {
  const w = world(),
    target = w.binding();
  await w.state.update(PROXY_FILINGS, () => ({
    receipts: [{ request: target.request, revision: target.revision, proxy: 'other' }],
  }));
  expect(await w.service.file('us1', 'a', 'b', target)).toMatchObject({ code: 'proxy_changed' });
  expect(await new ProxySignIns({}, w.vault, w.state).file('us1', 'a', 'b', target)).toMatchObject({ status: 503 });
  expect(await new ProxySignIns(w.config, {}, w.state).file('us1', 'a', 'b', target)).toMatchObject({ status: 503 });
});
test('success receipts are bounded and never carry credentials', async () => {
  const w = world(),
    target = w.binding();
  await w.state.update(PROXY_FILINGS, () => ({
    receipts: Array.from({ length: 32 }, (_, i) => ({
      request: '00000000-0000-4000-8000-' + String(i + 2).padStart(12, '0'),
      revision: 'older',
      proxy: 'old',
    })),
  }));
  expect(await w.service.file('us1', 'secret-user', 'secret-pass', target)).toEqual({ kind: 'filed' });
  const stored = await w.state.read(PROXY_FILINGS);
  expect(stored.ok && stored.value?.receipts.length).toBe(32);
  expect(JSON.stringify(stored)).not.toContain('secret-user');
  expect(JSON.stringify(stored)).not.toContain('secret-pass');
});

test('one reference cannot file two different sign-in fields', async () => {
  const w = world();
  w.set({ ...GOOD, pool: { ...GOOD.pool, us1: { ...GOOD.pool.us1, password: GOOD.pool.us1.username } } });
  expect(await w.service.file('us1', 'a', 'b', w.binding())).toMatchObject({ code: 'no_sign_in' });
  expect(await w.held()).toEqual([]);
});
