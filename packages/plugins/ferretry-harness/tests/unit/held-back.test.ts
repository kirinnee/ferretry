import { describe, expect, test } from 'bun:test';
import { definePort, type FerretId } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fixedClock, testHost } from '@ferretry/kernel/testing';
import { Harnesses, StartDecide, type Harness, type StartDecideInput } from '@ferretry/core-ferrets/contract';
import { emptyChildEnvironment, FakeRunner, sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { ok } from '@ferretry/std';
import { fakeLogins } from '@ferretry/plugin-logins/contract/testing';
import { FERRETRY_HARNESS_NOT_OFFERED as SENTENCE } from '../../contract/index.ts';
import { ferretryHarnessDaemon } from '../../daemon/index.ts';

const KEYS = ['ferretry-free', 'ferretry-strict'] as const;

const Probe = definePort<{
  harness(key: string): Harness | undefined;
  decide(input: StartDecideInput): Promise<{ allow: boolean; reason?: string }>;
}>('held-back-probe');
const owner = implementDaemon(
  definePlugin({
    id: 'ferrets',
    title: 'Held back test owner',
    version: '5.0.0',
    api: 5,
    core: true,
    kinds: [],
    provides: { probe: Probe },
    hooks: { offers: [{ hook: Harnesses }, { hook: StartDecide }] },
  }),
  {
    build: ctx => ({
      provides: {
        probe: {
          harness: key => ctx.hooks.providers(Harnesses).get(key),
          decide: input => ctx.hooks.decide(StartDecide, input),
        },
      },
    }),
  },
);

/** The plugin held back, with a login it could really start on. */
const heldBack = async () =>
  await testHost({
    plugins: [owner, ferretryHarnessDaemon(false)],
    clock: fixedClock('2026-12-23T09:00:00Z'),
    uses: {
      logins: {
        ...fakeLogins(),
        launchRefusal: async () => undefined,
        providerPlan: async () =>
          ok({
            wire: 'anthropic-messages',
            keyVar: 'ANTHROPIC_API_KEY',
            baseUrlVar: 'ANTHROPIC_BASE_URL',
            defaultModel: 'glm-5.1',
          }),
      },
      acp: {},
      ferrets: {},
    },
  });

const asked = (extra: Partial<StartDecideInput>): StartDecideInput => ({
  ferret: 'f1' as FerretId,
  name: 'Fern',
  role: 'lead',
  harness: 'ferretry-strict',
  folder: '/work',
  by: 'owner',
  login: 'glm',
  ...extra,
});

describe('Ferretry’s own agent, held back', () => {
  test('every start is refused with the one sentence, whoever asks: a person, a ferret, a loop, a restart or a revive', async () => {
    const host = await heldBack();
    const probe = host.provided(Probe);
    for (const harness of KEYS)
      for (const by of ['owner', 'ferret', 'pack', 'board', 'warden', 'loop', 'resume'] as const)
        expect({ harness, by, ...(await probe.decide(asked({ harness, by }))) }).toMatchObject({
          harness,
          by,
          allow: false,
          reason: SENTENCE,
        });
    await host.stop();
  });

  test('a start with no login, and one that asks for fast mode, read the same sentence: nothing a person can fix', async () => {
    const host = await heldBack();
    const probe = host.provided(Probe);
    for (const extra of [{ login: undefined }, { fast: true }])
      expect(await probe.decide(asked(extra))).toMatchObject({ allow: false, reason: SENTENCE });
    await host.stop();
  });

  test('another harness starts as before', async () => {
    const host = await heldBack();
    expect((await host.provided(Probe).decide(asked({ harness: 'claude-code' }))).allow).toBe(true);
    await host.stop();
  });

  test('the launch itself refuses too, a start and a revive: a waiting start was decided before', async () => {
    const host = await heldBack();
    for (const key of KEYS) {
      const harness = host.provided(Probe).harness(key);
      if (harness === undefined) throw new Error(key);
      const sample = sampleLaunchSpec(key);
      const spec = { ...sample, home: await harness.homeFor(sample.ferret), login: 'glm' };
      const runner = new FakeRunner();
      const refused = { name: 'LaunchRefusal', message: SENTENCE };
      await expect(harness.start(spec, runner, emptyChildEnvironment())).rejects.toMatchObject(refused);
      await expect(harness.resume(spec, runner, emptyChildEnvironment(), 'session-1')).rejects.toMatchObject(refused);
      expect(runner.starts).toBe(0);
    }
    await host.stop();
  });
});
