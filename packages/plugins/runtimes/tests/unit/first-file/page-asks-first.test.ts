/**
 * The page asks BEFORE it writes what the config layer would hold: a held set is written nowhere, so without the question a paired
 * device could never save it. Through the composed daemon; the names are made up.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { governedDeviceStanding, ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { DaemonImplementation } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import {
  fakeLoginChanges,
  fakeLoginEnvImport,
  fakeLogins,
  sampleLogin,
} from '@ferretry/plugin-logins/contract/testing';
import { hostAssembly, runtimesDaemon } from '../../../daemon/index.ts';
import { settingsOwners } from '../../support/settings-owners.ts';
import { cleanupWorlds, fleetWorld } from '../support/fleet-world.ts';

afterEach(cleanupWorlds);

/** Two ready logins, `amber` and `birch`, and one runtime file; the caller starts as a paired device with no fresh passkey. */
async function compose(runtimes: Record<string, unknown> = {}) {
  const world = await fleetWorld();
  let standing = governedDeviceStanding('dev-1');
  const files = { evening: { login: 'birch', profile: 'default' }, ...runtimes };
  const host = await testHost({
    plugins: [
      ...settingsOwners(),
      runtimesDaemon(ctx =>
        hostAssembly({ ...ctx, kernel: { ...ctx.kernel, roots: world.roots } } as never),
      ) as DaemonImplementation<any>,
    ],
    fakes: {
      ferrets: new FakeFerrets(),
      logins: fakeLogins(['amber', 'birch'].map(id => sampleLogin(id, { store: 'ferretry' }))),
      loginChanges: fakeLoginChanges(),
      loginEnvImport: fakeLoginEnvImport(),
      vault: new FakeVault(),
    },
    gate: Object.assign(new StandInAdmission(() => standing), {
      judgeConfigWrite: () => (standing.governance?.governed === true ? ('hold' as const) : ('apply' as const)),
    }),
    config: {
      runtimes: files,
      profiles: { default: { contents: ['modelSets/heavy'] }, second: { contents: ['modelSets/heavy'] } },
      'model-sets': { heavy: { models: ['claude-opus-5-5'], default: 'claude-opus-5-5' } },
    },
    ownerHome: world.person,
    executables: ['/fixture/bin/claude', '/fixture/bin/codex'],
    searchPath: '/fixture/bin',
    spawn: () => ({ code: 0, stdout: '', stderr: '' }) as never,
  });
  return { host, confirm: () => (standing = ownerStanding() as typeof standing) };
}

const put = (name: string, credential: string) => ({
  kind: 'runtime.put',
  name,
  credential,
  profile: 'default',
  harness: 'claude-code',
  create: true,
});
async function stage(host: TestHost, change: unknown): Promise<string> {
  const staged = await host.request('POST', '/v1/runtimes/proposals', { body: { change } });
  expect([staged.status, staged.status === 200 ? '' : JSON.stringify(staged.json())]).toEqual([200, '']);
  return staged.json<{ id: string }>().id;
}
async function apply(host: TestHost, id: string): Promise<{ status: number; said: string }> {
  const answer = await host.request('POST', `/v1/runtimes/proposals/${id}/apply`, { body: {} });
  return { status: answer.status, said: JSON.stringify(answer.json()) };
}
const loginOf = async (host: TestHost, name: string): Promise<string | undefined> =>
  (await host.request('GET', '/v1/runtimes'))
    .json<{ runtimes: { name: string; credential: { id: string } }[] }>()
    .runtimes.filter(row => row.name === name)
    .map(row => row.credential.id)[0];

/** Asked once, nothing written, still pending; then the same change goes through with the owner's yes. */
async function asksThenWrites(world: Awaited<ReturnType<typeof compose>>, change: unknown, words: string) {
  const id = await stage(world.host, change);
  const asked = await apply(world.host, id);
  expect(asked.said).toContain('grant_step_up_required');
  expect(asked.said).toContain(words);
  world.confirm();
  const done = await apply(world.host, id);
  expect([done.status, done.status === 200 ? '' : done.said]).toEqual([200, '']);
}

describe('a paired device is asked for the passkey, then the change is written', () => {
  it('a runtime under the name of another login’s own runtime', async () => {
    const world = await compose({ early: { login: 'amber', profile: 'default' } });
    await asksThenWrites(world, { ...put('amber', 'birch'), profile: 'second' }, 'change this runtime');
    expect(await loginOf(world.host, 'amber')).toBe('birch');
  });

  it('a runtime renamed, to a new name or to that one: its old file goes away, which the config layer holds', async () => {
    for (const to of ['night', 'amber']) {
      const world = await compose({ early: { login: 'amber', profile: 'default' } });
      await asksThenWrites(world, { kind: 'runtime.rename', name: 'evening', to }, 'rename this runtime');
      expect(await loginOf(world.host, to)).toBe('birch');
    }
  });

  it('the removal of a runtime Ferretry makes itself, and of a file that only repeats it', async () => {
    for (const runtimes of [{}, { amber: { login: 'amber', profile: 'default' } }]) {
      const world = await compose(runtimes);
      expect(await loginOf(world.host, 'amber')).toBe('amber');
      await asksThenWrites(world, { kind: 'runtime.remove', name: 'amber' }, 'remove this runtime');
      expect(await loginOf(world.host, 'amber')).toBeUndefined();
    }
  });
});

describe('a paired device is not asked', () => {
  it('to save the runtime Ferretry makes for a login, on that login, or to add one under a new name', async () => {
    const { host } = await compose();
    for (const change of [
      { ...put('amber', 'amber'), create: false },
      { ...put('morning', 'amber'), profile: 'second' },
    ]) {
      const done = await apply(host, await stage(host, change));
      expect([done.status, done.status === 200 ? '' : done.said]).toEqual([200, '']);
    }
    expect(await loginOf(host, 'morning')).toBe('amber');
  });
});
