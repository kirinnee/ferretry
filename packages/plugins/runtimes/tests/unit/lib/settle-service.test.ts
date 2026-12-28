/** `FleetCatalogService.settle`: what a launch file is answered, and what is written for it. */
import { describe, expect, it } from 'bun:test';
import type { FleetManifest } from '../../../daemon/lib/manifest.ts';
import type { FleetApplyPlan, FleetProvisioner } from '../../../daemon/lib/provisioning.ts';
import { EMPTY_RUNTIME_IDS } from '../../../daemon/lib/account/ids.ts';
import { FleetCatalogRefusal, type FleetCatalogServiceDeps } from '../../../daemon/lib/service/catalog-service.ts';
import { twoHarnessWorld } from '../../support/two-harness-world.ts';

const RUNTIME = 'claude-default';
/** The manifest of the machine as it is published. */
const published = async (): Promise<FleetManifest> => {
  const { service, plans } = twoHarnessWorld();
  await service.publishFromFiles();
  return plans[0]?.manifest as FleetManifest;
};
const plainProvisioner = (plans: FleetApplyPlan[]): Pick<FleetProvisioner, 'preview' | 'apply'> => ({
  preview: async plan => ({ ...plan, sharedHistory: [] }),
  apply: async plan => {
    plans.push(plan);
    return {
      accountCount: 2,
      operationCount: 0,
      manifestPath: '/fy/fleet/manifest.json',
      prunedWrappers: [],
      sharedHistory: [],
    };
  },
});

/** The machine as published, its provisioner able to say how a home stands. */
const world = async (lines: 'stand' | 'move', overrides: Partial<FleetCatalogServiceDeps> = {}) => {
  const manifest = await published();
  const plans: FleetApplyPlan[] = [];
  const { service } = twoHarnessWorld({
    publishedManifest: async () => manifest,
    // The same numbers as the published rows have.
    ids: async () => ({
      ...EMPTY_RUNTIME_IDS,
      runtimes: Object.fromEntries(manifest.runtimes.map(({ name, id }) => [name, { id, formerNames: [] }])),
    }),
    provisioner: { ...plainProvisioner(plans), homeStanding: async () => ({ lines, marked: false }) },
    ...overrides,
  });
  return { service, plans };
};

describe('a launch file that asks', () => {
  it('should be let on when its home stands, and nothing is written', async () => {
    const { service, plans } = await world('stand');
    expect(await service.settle(RUNTIME, 1)).toEqual({ outcome: 'settled' });
    expect(plans).toEqual([]);
    // One that cannot say how a home stands holds nobody up.
    const { preview, apply } = plainProvisioner([]);
    const plain = await world('move', { provisioner: { preview, apply } });
    expect(await plain.service.settle(RUNTIME, 1)).toEqual({ outcome: 'settled' });
  });

  it('should start itself again when its home moved, once it is written', async () => {
    const asked: number[] = [];
    const { service, plans } = await world('move', {
      windows: {
        look: async () => ({ now: 'none' }),
        settled: async () => ({ now: 'none' }),
        asking: async (pid, work) => {
          asked.push(pid);
          return await work();
        },
      },
    });
    expect(await service.settle(RUNTIME, 4711)).toEqual({ outcome: 'changed' });
    expect([asked, plans.length]).toEqual([[4711], 1]);
  });

  it('should start itself again when somebody published while it waited', async () => {
    const manifest = await published();
    let reads = 0;
    const { service } = await world('stand', {
      publishedManifest: async () => {
        reads += 1;
        return { ...manifest, generatedAt: `moment ${String(reads)}` };
      },
    });
    expect(await service.settle(RUNTIME, 1)).toEqual({ outcome: 'changed' });
  });

  it('should be refused in words for a name nobody has, and while the tools are not known yet', async () => {
    const { service } = await world('stand');
    expect(await service.settle('nobody', 1)).toEqual({
      outcome: 'refused',
      reason: 'There is no runtime called "nobody".',
    });
    const early = await world('move', { toolSilent: () => 'unasked' });
    expect(await early.service.settle(RUNTIME, 1)).toEqual({
      outcome: 'refused',
      reason: 'Ferretry is still starting. Try again in a moment.',
    });
    expect(early.plans).toEqual([]);
  });

  it('should be told of a refusal, and any other fault is no answer', async () => {
    const failing = await world('stand', {
      modelCatalogs: async () => {
        throw new Error('closed');
      },
    });
    await expect(failing.service.settle(RUNTIME, 1)).rejects.toThrow('closed');
    const { service: refusing } = await world('stand', {
      modelCatalogs: async () => {
        throw new FleetCatalogRefusal('fleet_change_refused', 'Not now.');
      },
    });
    expect(await refusing.settle(RUNTIME, 1)).toEqual({ outcome: 'refused', reason: 'Not now.' });
  });
});
