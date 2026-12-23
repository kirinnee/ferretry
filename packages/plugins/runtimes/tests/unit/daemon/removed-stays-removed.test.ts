/**
 * A runtime the owner removed stays removed: `runtimes.yaml` `withoutRuntime` lists the logins Ferretry derives nothing
 * for. Removing the last runtime somebody made on a login (or a derived one) adds the login; adding one takes it out.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { RUNTIME_ITEMS } from '../../../contract/index.ts';
import { cleanupWorlds } from '../support/fleet-world.ts';
import { change, compose, names } from './composed-runtimes-support.ts';

afterEach(cleanupWorlds);

describe('removed stays removed', () => {
  it('removing a runtime Ferretry derived keeps it gone, and says so', async () => {
    const { host, saved } = await compose({ runtimes: {} });
    expect(await names(host)).toEqual(['claude-two', 'claude-you']);
    const staged = await host.request('POST', '/v1/runtimes/proposals', {
      body: { change: { kind: 'runtime.remove', name: 'claude-you' } },
    });
    expect(JSON.stringify(staged.json())).toContain(
      'Ferretry will not make one for this login again; add one any time.',
    );
    const applied = await host.request('POST', `/v1/runtimes/proposals/${staged.json<{ id: string }>().id}/apply`, {
      body: {},
    });
    expect([applied.status, applied.status === 200 ? '' : JSON.stringify(applied.json())]).toEqual([200, '']);
    expect(saved()?.withoutRuntime).toEqual(['claude-you']);
    expect(await names(host)).toEqual(['claude-two']);
  });

  it('removing the last runtime somebody made on a login adds the login; one of two does not', async () => {
    const { host, saved } = await compose({
      runtimes: {
        'claude-you': { login: 'claude-you', profile: 'default' },
        'claude-you-2': { login: 'claude-you', profile: 'default' },
        'claude-two': { login: 'claude-two', profile: 'default' },
      },
    });
    expect((await change(host, { kind: 'runtime.remove', name: 'claude-you-2' })).status).toBe(200);
    expect(saved()?.withoutRuntime).toBeUndefined();
    expect((await change(host, { kind: 'runtime.remove', name: 'claude-you' })).status).toBe(200);
    expect(saved()?.withoutRuntime).toEqual(['claude-you']);
    expect(await names(host)).toEqual(['claude-two']);
  });

  it('adding a runtime on the login takes it out again', async () => {
    const { host, saved } = await compose({
      runtimes: {},
      'runtimes.yaml': { withoutRuntime: ['claude-you', 'claude-two'] },
    });
    expect(await names(host)).toEqual([]);
    const added = await change(host, {
      kind: 'runtime.put',
      name: 'work',
      credential: 'claude-you',
      profile: 'default',
      create: true,
    });
    expect([added.status, added.status === 200 ? '' : JSON.stringify(added.json())]).toEqual([200, '']);
    expect(saved()?.withoutRuntime).toEqual(['claude-two']);
    expect(await names(host)).toEqual(['work']);
  });

  it('the default runtime is still not removable', async () => {
    const { host } = await compose({
      runtimes: { 'claude-default': { login: 'claude-you', profile: 'default' } },
      'runtimes.yaml': { defaultRuntime: 'claude-default' },
    });
    expect((await change(host, { kind: 'runtime.remove', name: 'claude-default' })).status).toBe(409);
  });

  it('removing a login together with its runtimes takes the login out of the list', async () => {
    const { host, saved } = await compose({
      runtimes: { 'claude-two': { login: 'claude-two', profile: 'default' } },
      'runtimes.yaml': { withoutRuntime: ['claude-two'] },
    });
    const removed = await change(host, { kind: 'credential.remove', id: 'claude-two', removeRuntimes: ['claude-two'] });
    expect([removed.status, removed.status === 200 ? '' : JSON.stringify(removed.json())]).toEqual([200, '']);
    expect(saved()?.withoutRuntime ?? []).toEqual([]);
  });

  it('adding one on the login of a derived one keeps both, and the default where it was', async () => {
    const { host, kernel } = await compose({ runtimes: {}, 'runtimes.yaml': { defaultRuntime: 'claude-you' } });
    const added = await change(host, {
      kind: 'runtime.put',
      name: 'work',
      credential: 'claude-you',
      profile: 'default',
      create: true,
    });
    expect([added.status, added.status === 200 ? '' : JSON.stringify(added.json())]).toEqual([200, '']);
    expect(await names(host)).toEqual(['claude-two', 'claude-you', 'work']);
    expect(kernel.config.collection(RUNTIME_ITEMS as never).get('claude-you')).toMatchObject({ login: 'claude-you' });
    const machine = (await host.request('GET', '/v1/runtimes/machine')).json<{ defaultRuntime: string }>();
    expect(machine.defaultRuntime).toBe('claude-you');
  });

  it('one nobody chose (another tool was set up on the login) does not come up when a Claude one is added', async () => {
    const { host, kernel } = await compose({
      runtimes: { open: { harness: 'opencode', login: 'claude-you', profile: 'default' } },
    });
    const added = await change(host, {
      kind: 'runtime.put',
      name: 'work',
      credential: 'claude-you',
      profile: 'default',
      create: true,
    });
    expect([added.status, added.status === 200 ? '' : JSON.stringify(added.json())]).toEqual([200, '']);
    expect([...kernel.config.collection(RUNTIME_ITEMS as never).keys()].sort()).toEqual(['open', 'work']);
  });
});
