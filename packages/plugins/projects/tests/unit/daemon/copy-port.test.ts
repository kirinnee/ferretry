/** What Git accounts' copy asks of Projects: no gate handed = refused, never allowed. */
import { describe, expect, test } from 'bun:test';
import { copyPort } from '../../../daemon/features/copy-port/index.ts';
import type { ScanDeps } from '../../../daemon/features/repos/scan.ts';
import { fakeMachine, registryOver } from './support.ts';

describe('adoptCopy', () => {
  test('refuses when no outside-the-home gate is handed, before anything is read', async () => {
    const { registry } = registryOver(fakeMachine(['/home/anna/work']));
    const registered = await registry.register({ kind: 'existing-folder', path: '/home/anna/work' });
    if (!registered.ok) throw new Error('registration failed');
    let looked = false;
    const scan = {
      browser: new Proxy({}, { get: () => (looked = true) }),
    } as unknown as ScanDeps;
    const port = copyPort({} as never, registry, fakeMachine(['/home/anna/work']), scan, () => undefined);
    const answer = await port.adoptCopy(registered.value.id, { path: '.' }, undefined as never);
    expect(answer.ok).toBe(false);
    expect(looked).toBe(false);
  });
});

describe('pinRepoAccount', () => {
  test('pins the account on the one row at that path, leaves the other rows, and refuses an unknown project', async () => {
    const { registry, store } = registryOver(fakeMachine(['/home/anna/work']));
    const registered = await registry.register({ kind: 'existing-folder', path: '/home/anna/work' });
    if (!registered.ok) throw new Error('registration failed');
    const id = registered.value.id;
    await store.update(async file => ({
      ...file,
      projects: file.projects.map(project => ({ ...project, repos: [{ path: 'app' }, { path: 'lib' }] })),
    }));
    const pinned = await registry.pinRepoAccount(id, 'lib', 'acct-2');
    expect(pinned.ok && pinned.value.repos).toEqual([{ path: 'app' }, { path: 'lib', account: 'acct-2' }]);
    const missing = await registry.pinRepoAccount('nope' as never, 'lib', 'acct-2');
    expect(missing.ok).toBe(false);
  });
});
