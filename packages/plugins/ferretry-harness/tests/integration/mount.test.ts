import { describe, expect, test } from 'bun:test';
import { definePort, type FerretId } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { Harnesses, StartDecide, type Harness } from '@ferretry/core-ferrets/contract';
import daemon from '../../daemon/index.ts';
import manifest from '../../manifest.ts';
import { APP_CALL_ROUTE, APP_GET_ROUTE, HARNESS_KEYS, SUBSCRIPTION_REFUSAL } from '../../contract/index.ts';

const Probe = definePort<{ harness(key: string): Harness | undefined; keys(): readonly string[] }>('fyh-probe');

/** Ferrets' stand-in: offers the two hooks the plugin takes, and lets the test read what was registered. */
const owner = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Harness test owner',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { probe: Probe },
    hooks: { offers: [{ hook: Harnesses }, { hook: StartDecide }] },
  }),
  {
    build(ctx) {
      return {
        provides: {
          probe: {
            harness: key => {
              const found = ctx.hooks.providers(Harnesses).get(key);
              return found === undefined ? undefined : found;
            },
            keys: () => [...ctx.hooks.providers(Harnesses).keys()],
          },
        },
      };
    },
  },
);

const mount = async () =>
  await testHost({
    plugins: [owner, daemon],
    clock: fixedClock('2026-12-08T09:00:00Z'),
    uses: { logins: {}, acp: {}, ferrets: {} },
  });

describe('the plugin mounts in a real host with nothing built yet', () => {
  test('both harness keys are registered, refuse a subscription and discover as not built', async () => {
    const host = await mount();
    const probe = host.provided(Probe);
    expect([...probe.keys()].sort()).toEqual([HARNESS_KEYS.free, HARNESS_KEYS.strict]);
    for (const key of [HARNESS_KEYS.free, HARNESS_KEYS.strict]) {
      const harness = probe.harness(key);
      expect(harness?.key).toBe(key);
      expect(harness?.subscriptionRefusal).toBe(SUBSCRIPTION_REFUSAL);
      expect(await harness?.discover()).toMatchObject({ found: false });
    }
    await host.stop();
  });

  test('each key names a canonical home of its own, so a start of ANY harness is not refused over it', async () => {
    const host = await mount();
    const probe = host.provided(Probe);
    const ferret = 'f-1' as FerretId;
    const free = String(await probe.harness(HARNESS_KEYS.free)?.homeFor(ferret));
    const strict = String(await probe.harness(HARNESS_KEYS.strict)?.homeFor(ferret));
    const other = String(await probe.harness(HARNESS_KEYS.free)?.homeFor('f-2' as FerretId));
    for (const home of [free, strict, other]) {
      expect(home.startsWith('/')).toBe(true);
      expect(home.endsWith('/')).toBe(false);
    }
    const overlap = (a: string, b: string) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
    expect(overlap(free, strict)).toBe(false);
    expect(overlap(free, other)).toBe(false);
    expect(free.endsWith(`/${HARNESS_KEYS.free}/f-1`)).toBe(true);
    await expect(probe.harness(HARNESS_KEYS.free)!.homeFor('../x' as FerretId)).rejects.toThrow('plain ferret ID');
    await host.stop();
  });

  test('the manifest declares the two routes and the one root it needs', () => {
    expect((manifest.actions?.routes ?? []).map(route => route.key)).toEqual([APP_GET_ROUTE, APP_CALL_ROUTE]);
    expect(manifest.permissions?.roots).toEqual(['agent-homes']);
    expect(manifest.kinds).toEqual(['harness']);
  });
});
