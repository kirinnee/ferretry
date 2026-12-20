import { expect, test } from 'bun:test';
import { Runners, AcpHarnesses, type Runner } from '@ferretry/core-ferrets/contract';
import { emptyChildEnvironment, sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import { definePort } from '@ferretry/kernel/contract';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import {
  CatalogParts,
  CatalogsPort,
  CatalogApprovedPartSchema,
  CatalogProvenanceSchema,
  type CatalogApprovedPart,
  type CatalogPartProvider,
  type CatalogPartReceipt,
} from '@ferretry/plugin-catalogs/contract';
import { err } from '@ferretry/std';
import { AcpPort } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';

const Probe = definePort<{ provider(): CatalogPartProvider }>('registry-acp-probe');
const target = { scope: 'machine' as const };
const part = {
  id: 'agent',
  name: 'Example agent',
  kind: 'harness',
  payload: {
    key: 'example',
    title: 'Example',
    version: '1.0.0',
    command: ['agent', '--stdio'],
    quirk: 'standard',
  },
};
const provenance = CatalogProvenanceSchema.parse({
  publisher: `fy_daemon_${'a'.repeat(43)}`,
  publisherName: 'Fixture',
  catalogId: `cat_${'c'.repeat(22)}`,
  catalogName: 'Fixture',
  itemId: `itm_${'i'.repeat(22)}`,
  kind: 'tool',
  name: 'example',
  version: 1,
  digest: `sha256:${'a'.repeat(64)}`,
});

test('the mounted provider needs committed registry approval, reloads it at boot, and revokes retained harnesses', async () => {
  let approved: readonly CatalogApprovedPart[] = [];
  const owner = implementDaemon(
    definePlugin({
      id: 'ferrets',
      title: 'Runner owner',
      version: '5.0.0',
      api: 5,
      core: true,
      kinds: [],
      hooks: { offers: [{ hook: Runners }, { hook: AcpHarnesses }] },
    }),
    { build: () => ({}) },
  );
  const registry = implementDaemon(
    definePlugin({
      id: 'catalogs',
      title: 'Registry authority',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { offers: [{ hook: CatalogParts }] },
      provides: { catalogs: CatalogsPort, probe: Probe },
    }),
    {
      build({ hooks }) {
        return {
          provides: {
            catalogs: {
              installs: async () => [],
              approvedParts: async kind => approved.filter(row => row.part.kind === kind),
            },
            probe: {
              provider() {
                const found = hooks.provider(CatalogParts, 'harness');
                if (found === 'unavailable') throw new Error('provider missing');
                return found;
              },
            },
          },
        };
      },
    },
  );
  let host = await testHost({ plugins: [owner, registry, daemon], executables: ['/opt/agent'], searchPath: '/opt' });
  try {
    const provider = host.provided(Probe).provider();
    const directory = host.provided(AcpPort).harnesses?.();
    if (directory === undefined) throw new Error('directory missing');
    const prepared = await provider.prepare({ part, target, previous: undefined });
    expect(prepared.view).toMatchObject({ requiresPasskey: true, trustedSourceOnly: true, destination: 'acp:example' });
    expect(directory.keys()).toEqual([]);
    const state = await prepared.apply({ bindings: {}, provenance, governance: undefined });
    const receipt: CatalogPartReceipt = { part, target, state };
    const retained = directory.resolve('acp:example');
    if (retained === undefined) throw new Error('harness missing');
    const spec = { ...sampleLaunchSpec('acp:example'), home: await retained.homeFor(sampleLaunchSpec().ferret) };
    let launches = 0;
    const runner = {
      key: 'acp',
      start: async () => {
        launches++;
        return err('failed');
      },
    } as unknown as Runner;
    // Calling the provider directly only wrote a receipt. It did not grant approval.
    await expect(retained.start(spec, runner, emptyChildEnvironment())).rejects.toThrow('no longer approved');
    expect(launches).toBe(0);
    approved = [CatalogApprovedPartSchema.parse({ installId: `cin_${'i'.repeat(22)}`, part, target, provenance })];
    expect(await retained.start(spec, runner, emptyChildEnvironment())).toEqual(err('failed'));
    expect(launches).toBe(1);
    host = await host.restart();
    expect(host.provided(AcpPort).harnesses?.()?.keys()).toEqual(['acp:example']);
    approved = [];
    await expect(retained.resume(spec, runner, emptyChildEnvironment(), 'old')).rejects.toThrow('no longer approved');
    host = await host.restart();
    expect(host.provided(AcpPort).harnesses?.()?.keys()).toEqual([]);
    const removal = await host.provided(Probe).provider().prepareRemove(receipt);
    await removal.apply();
    await removal.rollback();
    await removal.rollback();
    expect(host.provided(AcpPort).harnesses?.()?.keys()).toEqual(['acp:example']);
    // Removal rollback restores data, never registry approval.
    const restored = host.provided(AcpPort).harnesses?.()?.resolve('acp:example');
    await expect(restored?.start(spec, runner, emptyChildEnvironment())).rejects.toThrow('no longer approved');
    for (const changed of [
      { part: { ...part, kind: 'tool' } },
      { part: { ...part, payload: { ...part.payload, key: 'other' } } },
      { part: { ...part, id: 'other' } },
    ])
      await expect(provider.prepareRemove({ ...receipt, ...changed })).rejects.toThrow('does not own');
    await expect(provider.prepare({ part: { ...part, kind: 'tool' }, target, previous: undefined })).rejects.toThrow(
      'not an ACP',
    );
  } finally {
    await host.stop();
  }
});
