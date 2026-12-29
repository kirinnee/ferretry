import { describe, expect, test } from 'bun:test';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import type { Log } from '@ferretry/kernel/contract';
import { HookEngine } from '@ferretry/kernel/host';
import { definePlugin } from '@ferretry/kernel/manifest';
import {
  ReferenceCatalog,
  ReferenceCatalogEntrySchema,
  type ReferenceCatalogInput,
  referenceCatalogLimit,
} from '@ferretry/plugin-conversation/contract';
import manifest from '../../../manifest.ts';
import { AgendaTopicMenu } from '../../../daemon/lib/topic-menu.ts';

const silent: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => silent };
const never = () => ({ promise: new Promise<'timeout'>(() => {}), cancel: () => {} });
const caller = {} as ReferenceCatalogInput['caller'];
const ask = (query?: string): ReferenceCatalogInput => ({
  ferret: 'f1',
  ...(query === undefined ? {} : { query }),
  caller,
});

const conversationOffering = definePlugin({
  id: 'conversation',
  title: 'Conversation',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  hooks: { offers: [{ hook: ReferenceCatalog }] },
});

const ROWS = [
  { id: 'A12', title: 'Harbour timetable', type: 'topic', state: 'open', token: 'TOKEN', digest: 'D' },
  { id: 'A9', title: 'Old plan', type: 'topic', state: 'archived' },
  { id: 'A31', title: 'Ferry fares', type: 'topic', state: 'open' },
];

/** A find that answers what the test says and records what it was asked. */
const finding = (rows: readonly unknown[], seen: unknown[] = []) =>
  ({
    find: async (query: unknown) => {
      seen.push(query);
      return { v: 1, entity: 'ask', rows, next: null, version: 1, indexedAt: '' };
    },
  }) as unknown as Pick<AsksApiV2, 'find'>;

describe('the `#` topic menu (reference.catalog)', () => {
  test('asks for the machine’s topics, open and archived, and no Request', async () => {
    const seen: unknown[] = [];
    await new AgendaTopicMenu(finding(ROWS, seen)).entries(ask());
    expect(seen).toEqual([{ type: ['topic'], requests: 'none', state: ['open', 'archived'], limit: 200 }]);
  });

  test('offers id, title and state; an archived topic is closed; nothing else leaves', async () => {
    const entries = await new AgendaTopicMenu(finding(ROWS)).entries(ask());
    expect(entries).toEqual([
      { token: 'A12', label: 'Harbour timetable', detail: 'open' },
      { token: 'A9', label: 'Old plan', detail: 'archived', closed: true },
      { token: 'A31', label: 'Ferry fares', detail: 'open' },
    ]);
    for (const entry of entries) expect(ReferenceCatalogEntrySchema.safeParse(entry).success).toBe(true);
  });

  test('a query narrows by the topic’s own number (T12), its id or its title, case ignored', async () => {
    const menu = new AgendaTopicMenu(finding(ROWS));
    expect((await menu.entries(ask('t12'))).map(entry => entry.token)).toEqual(['A12']);
    expect((await menu.entries(ask('A12'))).map(entry => entry.token)).toEqual(['A12']);
    expect((await menu.entries(ask('FERRY'))).map(entry => entry.token)).toEqual(['A31']);
    expect(await menu.entries(ask('zzz'))).toEqual([]);
  });

  test('a long title is cut, never refused, and no more than the catalog limit leave', async () => {
    const many = Array.from({ length: 300 }, (_, index) => ({
      id: `A${index + 1}`,
      title: 'x'.repeat(240),
      type: 'topic',
      state: 'open',
    }));
    const entries = await new AgendaTopicMenu(finding(many)).entries(ask());
    expect(entries).toHaveLength(referenceCatalogLimit('#'));
    expect(entries.every(entry => ReferenceCatalogEntrySchema.safeParse(entry).success)).toBe(true);
  });
});

describe('Agenda takes the `#` menu with Conversation as an optional use', () => {
  test('the manifest takes reference.catalog keyed `#`', () => {
    expect(
      manifest.hooks?.takes?.some(
        (take: { hook: { name: string }; key?: string }) =>
          take.hook.name === ReferenceCatalog.name && take.key === '#',
      ),
    ).toBe(true);
    expect(Object.keys(manifest.needs ?? {})).not.toContain('conversation');
  });

  test('with Conversation on, the kernel plans Agenda as the `#` provider; with it absent, nobody is asked', () => {
    const on = HookEngine.plan([conversationOffering, manifest], silent, never);
    expect(on.refusals.filter(refusal => refusal.plugins.includes('agenda'))).toEqual([]);
    expect(on.engine.providerPlugin(ReferenceCatalog, '#')).toBe('agenda');
    const off = HookEngine.plan([manifest], silent, never);
    expect(off.engine.providerPlugin(ReferenceCatalog, '#')).toBeUndefined();
  });
});
