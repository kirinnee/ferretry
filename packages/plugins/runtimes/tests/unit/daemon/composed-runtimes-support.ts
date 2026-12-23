/** A composed Runtimes daemon over the kernel test host with two ready Claude logins, and the calls the tests make on it. */
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import type { KernelPorts } from '@ferretry/kernel/contract';
import type { DaemonImplementation } from '@ferretry/kernel/manifest';
import { type TestHost, testHost } from '@ferretry/kernel/testing';
import {
  fakeLoginChanges,
  fakeLoginEnvImport,
  fakeLogins,
  sampleLogin,
} from '@ferretry/plugin-logins/contract/testing';
import { RUNTIMES_CONFIG, RUNTIME_ITEMS } from '../../../contract/index.ts';
import { hostAssembly, runtimesDaemon } from '../../../daemon/index.ts';
import { settingsOwners } from '../../support/settings-owners.ts';
import { fleetWorld } from '../support/fleet-world.ts';

const BASE = {
  profiles: { default: { contents: ['modelSets/heavy'] } },
  'model-sets': { heavy: { models: ['claude-opus-5-5'], default: 'claude-opus-5-5' } },
};

export async function compose(config: Record<string, unknown>) {
  const world = await fleetWorld();
  let kernel: KernelPorts | undefined;
  const daemon = runtimesDaemon(ctx =>
    hostAssembly({ ...ctx, kernel: { ...ctx.kernel, roots: world.roots } } as never),
  );
  const host = await testHost({
    plugins: [
      ...settingsOwners(),
      {
        ...daemon,
        build(ctx) {
          kernel = ctx.kernel;
          return daemon.build!(ctx as never);
        },
      } as DaemonImplementation<any>,
    ],
    fakes: {
      ferrets: new FakeFerrets(),
      logins: fakeLogins([
        sampleLogin('claude-you', { store: 'ferretry' }),
        sampleLogin('claude-two', { store: 'ferretry' }),
      ]),
      loginChanges: fakeLoginChanges(),
      loginEnvImport: fakeLoginEnvImport(),
      vault: new FakeVault(),
    },
    gate: Object.assign(new StandInAdmission(() => ownerStanding()), { judgeConfigWrite: () => 'apply' as const }),
    config: { ...BASE, ...config },
    ownerHome: world.person,
    executables: ['/fixture/bin/claude', '/fixture/bin/codex'],
    searchPath: '/fixture/bin',
    spawn: () => ({ code: 0, stdout: '', stderr: '' }) as never,
  });
  if (kernel === undefined) throw new Error('the real Runtimes daemon did not build');
  const ports = kernel as KernelPorts;
  return {
    host,
    kernel: ports,
    saved: () => ports.config.file(RUNTIMES_CONFIG as never) as { withoutRuntime?: string[] } | undefined,
    file: (name: string) =>
      ports.config.collection(RUNTIME_ITEMS as never).get(name) as Record<string, unknown> | undefined,
  };
}

/** Stages and applies one change as the owner; answers the apply (or the refused staging). */
export async function change(host: TestHost, body: unknown) {
  const staged = await host.request('POST', '/v1/runtimes/proposals', { body: { change: body } });
  if (staged.status !== 200) return staged;
  return await host.request('POST', `/v1/runtimes/proposals/${staged.json<{ id: string }>().id}/apply`, { body: {} });
}

/** Every runtime's stored name, sorted. */
export const names = async (host: TestHost): Promise<string[]> =>
  (await host.request('GET', '/v1/runtimes'))
    .json<{ runtimes: { name: string }[] }>()
    .runtimes.map(row => row.name)
    .sort();

/** A status and the sentence that went with it when it was not 200: what an `expect` should compare. */
export const outcome = (response: { status: number; json<T>(): T }): [number, string] => [
  response.status,
  response.status === 200 ? '' : JSON.stringify(response.json()),
];
