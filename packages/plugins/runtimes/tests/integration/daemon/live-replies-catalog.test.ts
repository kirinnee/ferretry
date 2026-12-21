/** The production Runtimes catalogue reads the applied Live replies switch, for both Replies views and harnesses. */
import { afterEach, expect, test } from 'bun:test';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import {
  fakeLogins,
  fakeLoginChanges,
  fakeLoginEnvImport,
  sampleLogin,
} from '@ferretry/plugin-logins/contract/testing';
import { RuntimesPort, type RuntimeView } from '@ferretry/plugin-runtimes/contract';
import { hostAssembly, runtimesDaemon } from '../../../daemon/index.ts';
import { repliesControl } from '../../../app/features/fleet/runtimes/replies-model.ts';
import { renderRuntime } from '../../../cli/lib/runtime/render.ts';
import { cleanupWorlds, fleetWorld } from '../../unit/support/fleet-world.ts';
import { settingsOwners } from '../../support/settings-owners.ts';

afterEach(cleanupWorlds);

test('the actual Live replies inventory controls the harness catalog, Settings Replies and runtime show, with explicit channels preserved', async () => {
  const fleet = await fleetWorld();
  const ferrets = new FakeFerrets();
  const facts = ferrets.harnessFacts('codex');
  ferrets.harnessFacts = () => ({
    ...facts!,
    protocol: {
      kind: 'app-server',
      streams: true,
      typedRoute: true,
      resumesTyped: true,
      evidence: 'synthetic streaming harness',
    },
  });
  // The kernel's inventory is the applied plugins.yaml switch, also read by Codex's own draft provider.
  let streaming: boolean | undefined = false;
  const host = await testHost({
    plugins: [
      ...settingsOwners(),
      runtimesDaemon(ctx => hostAssembly({ ...ctx, kernel: { ...ctx.kernel, roots: fleet.roots } } as never)),
    ],
    fakes: {
      ferrets,
      logins: fakeLogins([sampleLogin('codex-you', { harness: 'codex', harnesses: ['codex'], store: 'ferretry' })]),
      loginChanges: fakeLoginChanges(),
      loginEnvImport: fakeLoginEnvImport(),
      vault: new FakeVault(),
    },
    gate: new StandInAdmission(() => ownerStanding()),
    pluginInventory: () =>
      streaming === undefined ? [] : [{ id: 'streaming', version: '5.0.0', core: false, on: streaming }],
    config: {
      runtimes: {
        'codex-default': { login: 'codex-you', profile: 'default' },
        'codex-typed': { login: 'codex-you', profile: 'default', channel: 'typed' },
        'codex-protocol': { login: 'codex-you', profile: 'default', channel: 'protocol' },
      },
      profiles: { default: { contents: [] } },
    },
    ownerHome: fleet.person,
    executables: ['/fixture/bin/codex'],
    searchPath: '/fixture/bin',
  });
  try {
    for (streaming of [false, true, undefined]) {
      const response = await host.request('GET', '/v1/runtimes');
      expect(response.status).toBe(200);
      const listed = response.json<{ runtimes: RuntimeView[] }>().runtimes;
      expect(listed).toHaveLength(3);
      // This production port is exactly the catalogue Codex's channel callback reads before every launch.
      const forHarness = await host.provided(RuntimesPort).catalog();
      for (const view of listed) {
        const expected =
          view.name === 'codex-protocol' || (view.name === 'codex-default' && streaming === true)
            ? 'protocol'
            : 'typed';
        expect(view.channel?.resolved).toBe(expected);
        const control = repliesControl(view);
        expect(control.kind).toBe('choice');
        if (control.kind !== 'choice') throw new Error('no Replies control');
        expect(control.value).toBe(expected);
        expect(renderRuntime(view)).toContain(`Replies: ${expected === 'protocol' ? 'Live' : 'Normal'}`);
        if (expected === 'protocol') {
          expect(view.channel?.why).toBe('Live for new conversations; a resumed conversation runs Normal.');
          expect(renderRuntime(view)).toContain(view.channel!.why!);
        }
        expect(forHarness.find(runtime => runtime.id === view.id)?.channel).toEqual(view.channel);
      }
    }
  } finally {
    await host.stop();
  }
});
