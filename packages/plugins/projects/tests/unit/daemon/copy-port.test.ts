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
