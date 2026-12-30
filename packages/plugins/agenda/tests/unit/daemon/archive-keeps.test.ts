import { describe, expect, test } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { ArchiveKeeps, type ArchiveKeepSource, type FerretId } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import type { Log } from '@ferretry/kernel/contract';
import { HookEngine } from '@ferretry/kernel/host';
import { definePlugin } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import agenda from '../../../daemon/index.ts';
import { agendaArchiveKeeps } from '../../../daemon/lib/archive-keeps.ts';
import manifest from '../../../manifest.ts';
import { raiseAsk } from './support.ts';

/**
 * Agenda's half of `session.archive-keeps` (ruling #46). The archive is OFF by default today and in 5.0 (no `afterHours`
 * in `archive.yaml`); this taker answers for when the owner turns it on. Today's rule (fyd.ts `hasOpenAgendaItem`): the
 * ferret's own agenda board holds an entry still `active` — an unanswered ask, an open notice or a parked item.
 */

const silent: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => silent };
const never = () => ({ promise: new Promise<'timeout'>(() => {}), cancel: () => {} });

/** Ferrets' offer as its manifest declares it: the hook object its contract exports (core is never imported whole). */
const ferretsOffering = definePlugin({
  id: 'ferrets',
  title: 'Ferrets',
  version: '5.0.0',
  api: 5,
  core: true,
  kinds: [],
  hooks: { offers: [{ hook: ArchiveKeeps }] },
});

const id = (ferret: string) => ferret as FerretId;

const asked = (asks: Pick<AsksApiV2, 'find' | 'standingItems'>) => {
  const source = agendaArchiveKeeps(asks);
  if (source.kind !== 'agenda') throw new Error('Agenda contributed something other than an agenda source');
  return async (ferret: string) => await source.hasOpenItem(id(ferret));
};

/** A find that answers what the test says and records what it was asked. */
const stub = (
  answer: (query: {
    readonly in?: string;
    readonly state?: readonly string[];
    readonly limit?: number;
  }) => Promise<readonly unknown[]>,
) =>
  ({
    find: async (query: never) => ({
      v: 1,
      entity: 'ask',
      rows: await answer(query),
      next: null,
      version: 1,
      indexedAt: '',
    }),
  }) as unknown as Pick<AsksApiV2, 'find'>;

describe('AK-A Agenda answers the archive: an open ask about the ferret', () => {
  test('AK-A1 an open ask keeps its ferret; one with none, or only answered and closed asks, does not', async () => {
    const store = new StubAsksV2Store();
    await raiseAsk(store, 'f1', 'open-one', { kind: 'yesno' });
    const answered = await raiseAsk(store, 'f2', 'done-one');
    await store.view('f2').close(answered, { reason: 'withdrawn' }, { requestId: 'close:1' as never });
    const hasOpen = asked(store.view('agenda'));
    expect(await hasOpen('f1')).toBe(true);
    expect(await hasOpen('f2')).toBe(false);
    expect(await hasOpen('f3')).toBe(false);
  });

  test('AK-A2 an open notice keeps its ferret too (today every active entry kept, notices included)', async () => {
    const store = new StubAsksV2Store();
    await raiseAsk(store, 'f1', 'heads-up', { kind: 'notice' });
    expect(await asked(store.view('agenda'))('f1')).toBe(true);
  });

  test('AK-A3 a snoozed ask is still open, so it keeps its ferret', async () => {
    expect(await asked(stub(async () => [{ id: 'A1', state: 'open', waiting: 'snoozed' }]))('f1')).toBe(true);
  });

  test('AK-A4 no leak across ferrets: one ferret’s open ask never keeps another, and only its own asks are read (one row is enough)', async () => {
    const store = new StubAsksV2Store();
    await raiseAsk(store, 'f1', 'mine');
    const hasOpen = asked(store.view('agenda'));
    expect(await hasOpen('f1')).toBe(true);
    expect(await hasOpen('f2')).toBe(false);

    const seen: unknown[] = [];
    await asked(
      stub(async query => {
        seen.push(query);
        return [];
      }),
    )('f2');
    expect(seen).toEqual([{ in: 'ferret:f2', state: ['open'], limit: 1 }]);
  });

  test('AK-A5 a question that is asked with another ferret’s open one keeps its ferret: the answer there is for it too', async () => {
    const joined = {
      ...stub(async () => []),
      standingItems: async (ferret: string) => (ferret === 'f1' ? ['A9' as never] : []),
    };
    expect(await asked(joined)('f1')).toBe(true);
    expect(await asked(joined)('f2')).toBe(false);
  });

  test('AK-A6 a read that fails rejects (keep live), never answers "nothing open"', async () => {
    const failing = stub(async () => {
      throw new Error('the agenda store is damaged');
    });
    await expect(asked(failing)('f1')).rejects.toThrow('the agenda store is damaged');
  });

  test('AK-A8 each ask reads afresh: once the ask is closed, the ferret is no longer kept', async () => {
    const store = new StubAsksV2Store();
    const ref = await raiseAsk(store, 'f1', 'one');
    const hasOpen = asked(store.view('agenda'));
    expect(await hasOpen('f1')).toBe(true);
    await store.view('f1').close(ref, { reason: 'withdrawn' }, { requestId: 'close:2' as never });
    expect(await hasOpen('f1')).toBe(false);
  });
});

describe('AK-A Agenda takes session.archive-keeps through Ferrets’ contract only', () => {
  test('AK-A9 the manifest takes the hook Ferrets offers, and the kernel plans it with no refusal and no new edge', () => {
    expect(manifest.hooks?.takes?.some(take => take.hook.name === ArchiveKeeps.name)).toBe(true);
    const { refusals, engine } = HookEngine.plan([ferretsOffering, manifest], silent, never);
    expect(refusals.filter(refusal => refusal.plugins.includes('agenda'))).toEqual([]);
    expect(engine.offererOf(ArchiveKeeps)).toBe('ferrets');
    expect(Object.keys(manifest.needs ?? {}).sort()).toEqual(['asks', 'ferrets']);
  });

  test('AK-A10 a real boot contributes ONE agenda source under Agenda’s id, answering from Asks', async () => {
    const asks = new StubAsksV2Store();
    await raiseAsk(asks, 'f1', 'one');
    const taken: { hooks?: Record<string, unknown> } = {};
    const capturing = {
      ...agenda,
      build: (ctx: never) => {
        const half = (agenda.build as (ctx: never) => { hooks: Record<string, unknown> })(ctx);
        taken.hooks = half.hooks;
        return half;
      },
    } as typeof agenda;
    const host = await testHost({
      plugins: [capturing],
      fakes: { asks: asks.view('agenda'), ferrets: new FakeFerrets() },
    });
    try {
      const contribute = taken.hooks?.['session.archive-keeps'] as () => readonly {
        readonly id: string;
        readonly item: ArchiveKeepSource;
      }[];
      const contributions = contribute();
      expect(contributions.map(each => [each.id, each.item.kind])).toEqual([['agenda', 'agenda']]);
      const [only] = contributions;
      if (only?.item.kind !== 'agenda') throw new Error('no agenda source');
      expect(await only.item.hasOpenItem(id('f1'))).toBe(true);
      expect(await only.item.hasOpenItem(id('f2'))).toBe(false);
    } finally {
      await host.stop();
    }
  });
});
