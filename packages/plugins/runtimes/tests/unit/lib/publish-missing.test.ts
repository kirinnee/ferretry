/** `FleetCatalogService.publishMissing`: it writes when a runtime has no row of its own tool, and at no other time. */
import { describe, expect, it } from 'bun:test';
import type { FleetManifest } from '../../../daemon/lib/manifest.ts';
import type { FleetCatalogServiceDeps } from '../../../daemon/lib/service/catalog-service.ts';
import { twoHarnessWorld } from '../../support/two-harness-world.ts';
import { builtInModelCatalogs, builtInPresets } from './fixtures/built-ins.ts';

const ALL = { catalogs: builtInModelCatalogs(), presets: builtInPresets() };

/** The manifest of a machine whose two runtimes are published with every catalog there is. */
const published = async (): Promise<FleetManifest> => {
  const { service, plans } = twoHarnessWorld({ modelCatalogs: async () => ALL });
  await service.publishFromFiles();
  return plans[0]?.manifest as FleetManifest;
};

/** What it answered, and how often it wrote. */
const ask = async (overrides: Partial<FleetCatalogServiceDeps>) => {
  const { service, plans } = twoHarnessWorld({ modelCatalogs: async () => ALL, ...overrides });
  return [await service.publishMissing(), plans.length];
};

describe('publishMissing', () => {
  it('should publish when nothing is published yet, and when one runtime has no row', async () => {
    const all = await published();
    const one = { ...all, runtimes: all.runtimes.slice(0, 1) };

    expect(await ask({})).toEqual(['applied', 1]);
    expect(await ask({ publishedManifest: async () => one })).toEqual(['applied', 1]);
  });

  it('should write nothing when every runtime has its row, though a row would read differently now', async () => {
    const all = await published();
    const older = { ...all, accounts: all.accounts.map(account => ({ ...account, defaultModel: 'an-older-model' })) };

    expect(await ask({ publishedManifest: async () => older })).toEqual(['unchanged', 0]);
  });

  it('should write nothing without the model catalogs', async () => {
    expect(await ask({ modelCatalogs: async () => ({ catalogs: {}, presets: [] }) })).toEqual(['skipped', 0]);
    expect(await ask({ modelCatalogs: undefined })).toEqual(['skipped', 0]);
  });

  it('should write nothing when a runtime would lose the models it has', async () => {
    const all = await published();
    const one = { ...all, runtimes: all.runtimes.slice(0, 1) };
    const { zai } = ALL.catalogs;

    expect(
      await ask({
        publishedManifest: async () => one,
        modelCatalogs: async () => ({ ...ALL, catalogs: { zai } as never }),
      }),
    ).toEqual(['skipped', 0]);
  });
});
