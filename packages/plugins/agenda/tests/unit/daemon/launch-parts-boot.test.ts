import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { LaunchParts, type FerretId, type LaunchPartSource } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import agenda from '../../../daemon/index.ts';
import { HELD_COMPACTION, RULES_COMPACTION } from '../../../daemon/lib/launch-parts.ts';
import manifest from '../../../manifest.ts';

const spec = (ferret: string, role: 'lead' | 'helper' = 'lead') => ({ ferret, role }) as never;

/** Boots Agenda and hands back what it contributes to `launch.parts`, and its provided api. */
async function boot(ferrets: FakeFerrets) {
  const taken: {
    hooks?: Record<string, unknown>;
    api?: { setMode(ferret: FerretId, enabled: boolean): Promise<unknown> };
  } = {};
  const capturing = {
    ...agenda,
    build: (ctx: never) => {
      const half = (
        agenda.build as unknown as (ctx: never) => { hooks: Record<string, unknown>; provides: { agenda: never } }
      )(ctx);
      taken.hooks = half.hooks;
      taken.api = half.provides.agenda;
      return half;
    },
  } as unknown as typeof agenda;
  const host = await testHost({ plugins: [capturing], fakes: { asks: new StubAsksV2Store().view('agenda'), ferrets } });
  const contribute = taken.hooks?.['launch.parts'] as () => readonly {
    readonly id: string;
    readonly item: LaunchPartSource;
  }[];
  return { host, contributions: contribute(), api: taken.api };
}

describe('agenda contributes FY_AGENDA to launch.parts (ports-pending: [contribute: agenda] launch flag)', () => {
  test('the manifest takes the launch.parts hook Ferrets offers', () => {
    expect(manifest.hooks?.takes?.some(take => take.hook.name === LaunchParts.name)).toBe(true);
  });

  test('a real boot contributes the agenda part: FY_AGENDA follows the recorded switch, else the machine default (on)', async () => {
    const ferrets = new FakeFerrets();
    ferrets.add({ id: 'f1' as FerretId });
    ferrets.add({ id: 'f2' as FerretId });
    const { host, contributions, api } = await boot(ferrets);
    try {
      expect(contributions.map(each => each.id)).toEqual(['agenda', 'agenda-compaction']);
      const [only] = contributions;
      if (only === undefined) throw new Error('no agenda part');
      expect(await only.item.parts(spec('f1'))).toEqual([{ kind: 'env', env: { FY_AGENDA: '1' } }]);
      await api?.setMode('f2' as FerretId, false);
      // Off, the lead is not given the agenda's texts at all (the launch asks `without`), and no line is added; a helper has no agenda.
      expect(await only.item.parts(spec('f2'))).toEqual([{ kind: 'env', env: { FY_AGENDA: '0' } }]);
      expect(await only.item.without?.({ ferret: 'f2', role: 'lead' })).toEqual(['agenda']);
      expect(await only.item.without?.({ ferret: 'f2', role: 'helper' })).toEqual([]);
      expect(await only.item.without?.({ ferret: 'f1', role: 'lead' })).toEqual([]);
      expect(await only.item.parts(spec('f2', 'helper'))).toEqual([{ kind: 'env', env: { FY_AGENDA: '0' } }]);
      expect(await only.item.parts(spec('f1'))).toEqual([{ kind: 'env', env: { FY_AGENDA: '1' } }]);
    } finally {
      await host.stop();
    }
  });

  test('after a compaction a lead reads its rules and items; a helper and a lead with agenda mode off read their rules alone', async () => {
    const ferrets = new FakeFerrets();
    ferrets.add({ id: 'f1' as FerretId });
    ferrets.add({ id: 'f2' as FerretId });
    const { host, contributions, api } = await boot(ferrets);
    try {
      const source = contributions.find(each => each.id === 'agenda-compaction')?.item;
      if (source === undefined) throw new Error('no compaction part');
      const part = (extra: object) => ({ kind: 'compaction', ...extra }) as never;
      expect(await source.parts(spec('f1'))).toEqual([RULES_COMPACTION, HELD_COMPACTION].map(part));
      expect(await source.parts(spec('f1', 'helper'))).toEqual([part(RULES_COMPACTION)]);
      await api?.setMode('f2' as FerretId, false);
      expect(await source.parts(spec('f2'))).toEqual([part(RULES_COMPACTION)]);
      expect(JSON.stringify(RULES_COMPACTION)).not.toMatch(/topic|item/u);
      expect(JSON.stringify(HELD_COMPACTION)).not.toMatch(/topic/u);
    } finally {
      await host.stop();
    }
  });
});
