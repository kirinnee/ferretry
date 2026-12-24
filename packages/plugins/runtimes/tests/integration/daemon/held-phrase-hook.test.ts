/**
 * A hold's own words reach a refused start through the COMPOSED Runtimes daemon: `runtime.start`'s `login` reads Usage's pauses
 * in force (the phrase worded in the zone the owner's device reported) and says exactly that phrase, never its own wording from
 * the budget's zone. A stand-in plays Usage; the rest is the real daemon over a temp fleet folder.
 */
import { afterEach, expect, it } from 'bun:test';
import { RuntimeStart, type RuntimeStartSource } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { ownerStanding, StandInAdmission } from '@ferretry/core-gate/contract/testing';
import { FakeVault } from '@ferretry/core-vault/contract/testing';
import { type DaemonImplementation, definePlugin, type HookInvoker, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import {
  fakeLoginChanges,
  fakeLoginEnvImport,
  fakeLogins,
  sampleLogin,
} from '@ferretry/plugin-logins/contract/testing';
import { UsagePort } from '@ferretry/plugin-usage/contract';
import { hostAssembly, runtimesDaemon } from '../../../daemon/index.ts';
import { cleanupWorlds, fleetWorld } from '../../unit/support/fleet-world.ts';

afterEach(cleanupWorlds);

/** The login's own budget view: over its daily hard limit, in the budget's zone (UTC). */
const OVER = {
  timeZone: 'UTC',
  timeZoneSet: false,
  level: 'over_hard',
  unpriced: 0,
  measured: true,
  daily: {
    hard: 10,
    spentUsd: 11,
    level: 'over_hard',
    startsAt: '2026-12-20T00:00:00.000Z',
    resetsAt: '2026-12-21T00:00:00.000Z',
  },
};
const HELD = 'over its daily budget on this machine (its $10.00 hard limit) until Sun 4:00 PM PST';

it('a refused start says the phrase Usage worded in the device zone', async () => {
  let hooks: HookInvoker | undefined;
  const asker = implementDaemon(
    definePlugin({
      id: 'start-asker',
      title: 'Start asker',
      version: '1.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { offers: [{ hook: RuntimeStart }] },
    }),
    {
      build: ctx => {
        hooks = ctx.hooks;
        return {};
      },
    },
  );
  const stand = implementDaemon(
    definePlugin({
      id: 'usage',
      title: 'Usage stand-in',
      version: '1.0.0',
      api: 5,
      core: false,
      kinds: [],
      provides: { usage: UsagePort },
    }),
    {
      build: () => ({
        provides: {
          usage: {
            pauses: () => [
              {
                login: 'claude-you' as never,
                phrase: HELD,
                pause: {
                  period: 'daily',
                  level: 'over_hard',
                  limitUsd: 10,
                  resetsAtMs: 1_800_000_000_000,
                  timeZone: 'UTC',
                },
              },
            ],
          } as never,
        },
      }),
    },
  );
  const fleet = await fleetWorld();
  const host = await testHost({
    plugins: [
      runtimesDaemon(ctx =>
        hostAssembly({ ...ctx, kernel: { ...ctx.kernel, roots: fleet.roots } } as never),
      ) as DaemonImplementation<any>,
      asker as DaemonImplementation<any>,
      stand as DaemonImplementation<any>,
    ],
    fakes: {
      ferrets: new FakeFerrets(),
      logins: fakeLogins([sampleLogin('claude-you', { store: 'ferretry', budget: OVER } as never)]),
      loginChanges: fakeLoginChanges(),
      loginEnvImport: fakeLoginEnvImport(),
      vault: new FakeVault(),
    },
    gate: new StandInAdmission(() => ownerStanding()),
    config: {
      runtimes: { 'claude-default': { login: 'claude-you', profile: 'default' } },
      profiles: { default: { contents: [] } },
    },
    ownerHome: fleet.person,
  });
  try {
    const source = hooks?.provider(RuntimeStart, 'runtimes') as RuntimeStartSource | 'unavailable' | undefined;
    if (source === undefined || source === 'unavailable') throw new Error('Runtimes provides no runtime.start');
    expect(await source.login('claude-you')).toEqual({ ok: false, sentence: `login claude-you is ${HELD}` });
  } finally {
    await host.stop();
  }
});
