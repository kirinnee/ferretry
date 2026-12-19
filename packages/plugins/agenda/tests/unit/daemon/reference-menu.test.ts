import { describe, expect, test } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { type Log } from '@ferretry/kernel/contract';
import { HookEngine } from '@ferretry/kernel/host';
import { definePlugin } from '@ferretry/kernel/manifest';
import { testHost } from '@ferretry/kernel/testing';
import {
  REFERENCE_CATALOG_MAX_ENTRIES,
  ReferenceCatalog,
  type ReferenceCatalogInput,
  ReferenceCatalogEntrySchema,
  referenceCatalogLimit,
} from '@ferretry/plugin-conversation/contract';
import manifest from '../../../manifest.ts';
import agenda from '../../../daemon/index.ts';
import { AgendaReferenceMenu } from '../../../daemon/lib/reference-menu.ts';
import { raiseAsk } from './support.ts';

const silent: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => silent };
const never = () => ({ promise: new Promise<'timeout'>(() => {}), cancel: () => {} });
const caller = {} as ReferenceCatalogInput['caller'];
const ask = (ferret: string, query?: string): ReferenceCatalogInput => ({
  ferret,
  ...(query === undefined ? {} : { query }),
  caller,
});

/** Conversation's offer as its manifest declares it: the hook object its contract exports. */
const conversationOffering = definePlugin({
  id: 'conversation',
  title: 'Conversation',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  hooks: { offers: [{ hook: ReferenceCatalog }] },
});

/** A find that answers what the test says and records what it was asked. */
const finding = (rows: readonly unknown[], seen: unknown[] = []) =>
  ({
    find: async (query: unknown) => {
      seen.push(query);
      return { v: 1, entity: 'ask', rows, next: null, version: 1, indexedAt: '' };
    },
  }) as unknown as Pick<AsksApiV2, 'find'>;

describe('the `!` reference menu (reference.catalog)', () => {
  test("offers one ferret's open asks: machine id, title, kind", async () => {
    const store = new StubAsksV2Store();
    await raiseAsk(store, 'f1', 'one', { title: 'Choose a colour' });
    await raiseAsk(store, 'f1', 'two', { title: 'Ship the badge?', kind: 'yesno' });
    await raiseAsk(store, 'f2', 'three', { title: 'Not yours' });
    const entries = await new AgendaReferenceMenu(store.view('agenda')).entries(ask('f1'));
    expect(entries.map(entry => [entry.label, entry.detail])).toEqual([
      ['Ship the badge?', 'yesno'],
      ['Choose a colour', 'task'],
    ]);
    expect(entries.every(entry => /^A[1-9][0-9]*$/u.test(entry.token))).toBe(true);
    for (const entry of entries) expect(ReferenceCatalogEntrySchema.safeParse(entry).success).toBe(true);
  });

  test('a ferret with no asks offers nothing', async () => {
    const store = new StubAsksV2Store();
    await raiseAsk(store, 'f1', 'one');
    expect(await new AgendaReferenceMenu(store.view('agenda')).entries(ask('nobody'))).toEqual([]);
  });

  test('a closed ask is not offered', async () => {
    const store = new StubAsksV2Store();
    const done = await raiseAsk(store, 'f1', 'one', { title: 'Done already' });
    await raiseAsk(store, 'f1', 'two', { title: 'Still open' });
    await store.view('f1').close(done, { reason: 'withdrawn' }, { requestId: 'close:1' as never });
    const entries = await new AgendaReferenceMenu(store.view('agenda')).entries(ask('f1'));
    expect(entries.map(entry => entry.label)).toEqual(['Still open']);
    expect(entries.some(entry => entry.closed !== undefined)).toBe(false);
  });

  test('the query narrows by id, title or kind, ignoring case', async () => {
    const store = new StubAsksV2Store();
    await raiseAsk(store, 'f1', 'one', { title: 'Choose a colour' });
    const two = await raiseAsk(store, 'f1', 'two', { title: 'Ship the badge?', kind: 'yesno' });
    const menu = new AgendaReferenceMenu(store.view('agenda'));
    const labels = async (query: string) => (await menu.entries(ask('f1', query))).map(entry => entry.label);
    expect(await labels('COLOUR')).toEqual(['Choose a colour']);
    expect(await labels(String(two).toLowerCase())).toContain('Ship the badge?');
    expect(await labels('yesno')).toEqual(['Ship the badge?']);
    expect(await labels('nothing like it')).toEqual([]);
    expect(await labels('  ')).toHaveLength(2);
  });

  test('is bounded by the prefix limit, and a long title is cut to the entry bound', async () => {
    const rows = Array.from({ length: REFERENCE_CATALOG_MAX_ENTRIES + 20 }, (_, index) => ({
      id: `A${index + 1}`,
      title: index === 0 ? 'x'.repeat(400) : `ask ${index + 1}`,
      type: 'task',
    }));
    const entries = await new AgendaReferenceMenu(finding(rows)).entries(ask('f1'));
    expect(entries).toHaveLength(referenceCatalogLimit('^'));
    expect(entries[0]?.label.length).toBeLessThanOrEqual(256);
    for (const entry of entries) expect(ReferenceCatalogEntrySchema.safeParse(entry).success).toBe(true);
  });

  test("asks one page of the ferret's own open asks only, never the others", async () => {
    const seen: unknown[] = [];
    await new AgendaReferenceMenu(finding([], seen)).entries(ask('f1'));
    expect(seen).toEqual([{ in: 'ferret:f1', state: ['open'], limit: referenceCatalogLimit('^') }]);
  });

  test('declares the demand Agenda’s own direct read of the same asks declares: none', () => {
    const menu = new AgendaReferenceMenu(finding([]));
    expect((menu as { demand?: unknown }).demand).toBeUndefined();
    // GET /v1/agenda/open is every ferret's open asks, the roll-up of what this menu lists for one ferret; the
    // per-ferret read (Asks') declares no capability either — the board is gated by who acts (docs/grants.md).
    const direct = manifest.actions.routes.filter(route => route.key === 'GET /v1/agenda/open');
    expect(direct).toHaveLength(1);
    expect(direct[0]?.capability).toBeUndefined();
    expect(direct[0]?.minimum).toBe('operator');
  });

  test('leaks no token, secret or digest: only id, title and kind reach an entry', async () => {
    const rows = [{ id: 'A1', title: 'Pick', type: 'task', summary: 'w', token: 'TOKEN', digest: 'D' }];
    const [entry] = await new AgendaReferenceMenu(finding(rows)).entries(ask('f1'));
    expect(Object.keys(entry ?? {}).sort()).toEqual(['detail', 'label', 'token']);
  });
});

describe('Agenda takes the `^` menu with Conversation as an optional use', () => {
  test('the manifest takes reference.catalog keyed `^` and uses Conversation, needing no plugin for it', () => {
    expect(
      manifest.hooks?.takes?.some(
        (take: { hook: { name: string }; key?: string }) =>
          take.hook.name === ReferenceCatalog.name && take.key === '^',
      ),
    ).toBe(true);
    expect(Object.keys(manifest.uses ?? {})).toContain('conversation');
    expect(Object.keys(manifest.needs ?? {})).not.toContain('conversation');
  });

  test('with Conversation on, the kernel plans Agenda as the `^` provider', () => {
    const { refusals, engine } = HookEngine.plan([conversationOffering, manifest], silent, never);
    expect(refusals.filter(refusal => refusal.plugins.includes('agenda'))).toEqual([]);
    expect(engine.providerPlugin(ReferenceCatalog, '^')).toBe('agenda');
  });

  test('with Conversation absent, Agenda boots, keeps its ports and nothing asks it', async () => {
    const store = new StubAsksV2Store();
    await raiseAsk(store, 'f1', 'one');
    const host = await testHost({
      plugins: [agenda],
      fakes: { asks: store.view('agenda'), ferrets: new FakeFerrets() },
    });
    try {
      expect(host.provided(manifest.provides!.agenda!)).toBeDefined();
      const { refusals, engine } = HookEngine.plan([manifest], silent, never);
      expect(refusals.filter(refusal => refusal.plugins.includes('agenda'))).toEqual([]);
      expect(engine.providerPlugin(ReferenceCatalog, '^')).toBeUndefined();
    } finally {
      await host.stop();
    }
  });
});
