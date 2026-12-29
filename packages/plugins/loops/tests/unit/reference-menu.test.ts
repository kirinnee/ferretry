import { describe, expect, test } from 'bun:test';
import { cap } from '@ferretry/core-gate/contract';
import type { Log } from '@ferretry/kernel/contract';
import { HookEngine } from '@ferretry/kernel/host';
import { definePlugin } from '@ferretry/kernel/manifest';
import {
  ReferenceCatalog,
  ReferenceCatalogEntrySchema,
  type ReferenceCatalogInput,
  referenceCatalogLimit,
} from '@ferretry/plugin-conversation/contract';
import type { LoopRow, LoopsApi, Page } from '../../contract/index.ts';
import { loopReferenceProvider } from '../../daemon/lib/reference-menu.ts';
import rounds from '../../../rounds/manifest.ts';
import manifest from '../../manifest.ts';

const silent: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => silent };
const never = () => ({ promise: new Promise<'timeout'>(() => {}), cancel: () => {} });
const caller = {} as ReferenceCatalogInput['caller'];
const ask = (query?: string, ferret = 'f1'): ReferenceCatalogInput => ({
  ferret,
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

const loop = (number: number, title: string, state: string, creator = 'owner'): LoopRow =>
  ({ id: `L${number}`, slug: `loop-${number}`, title, state, creator }) as unknown as LoopRow;

/** A loops list that pages by `size`, so the walk across pages is covered too. */
const listing = (rows: readonly LoopRow[], size = 100): Pick<LoopsApi, 'list'> => ({
  list: async ({ cursor, limit }: { cursor?: string; limit?: number }): Promise<Page<LoopRow>> => {
    const from = cursor === undefined ? 0 : Number(cursor);
    const take = Math.min(size, limit ?? size);
    const next = from + take;
    return { rows: rows.slice(from, next), nextCursor: next < rows.length ? String(next) : null };
  },
});

const LOOPS = [
  loop(2, 'Old sweep', 'done'),
  loop(4, 'Nightly sweep', 'on'),
  loop(7, 'Docs tidy', 'paused', 'f1'),
  loop(8, 'Paused by hand', 'off', 'f2'),
];

describe('the `~` loop menu (reference.catalog)', () => {
  test('offers id, name and state: the ferret’s own loops first, a done loop closed', async () => {
    const entries = await loopReferenceProvider(() => listing(LOOPS)).entries(ask());
    expect(entries).toEqual([
      { token: 'L7', label: 'Docs tidy', detail: 'paused' },
      { token: 'L2', label: 'Old sweep', detail: 'done', closed: true },
      { token: 'L4', label: 'Nightly sweep', detail: 'on' },
      { token: 'L8', label: 'Paused by hand', detail: 'off' },
    ]);
    for (const entry of entries) expect(ReferenceCatalogEntrySchema.safeParse(entry).success).toBe(true);
  });

  test('a word typed finds a loop on any page, not only in the first `limit` rows', async () => {
    const many = Array.from({ length: 450 }, (_, index) =>
      loop(index + 1, index === 449 ? 'Newest harvest' : `Loop ${index + 1}`, 'on'),
    );
    const found = await loopReferenceProvider(() => listing(many, 100)).entries(ask('harvest'));
    expect(found.map(entry => entry.token)).toEqual(['L450']);
  });

  test('it declares the demand the loops list route declares (GET /v1/loops: fleet use), so a device off the fleet learns no name', () => {
    const route = rounds.actions.routes.find(each => each.key === 'GET /v1/loops');
    expect(route?.capability).toBeDefined();
    expect(loopReferenceProvider(() => listing(LOOPS)).demand).toEqual(route?.capability as never);
    expect(loopReferenceProvider(() => listing(LOOPS)).demand).toEqual(cap('fleet', 'use'));
  });

  test('a query narrows by id or name, case ignored', async () => {
    const provider = loopReferenceProvider(() => listing(LOOPS));
    expect((await provider.entries(ask('l4'))).map(entry => entry.token)).toEqual(['L4']);
    expect((await provider.entries(ask('SWEEP'))).map(entry => entry.token)).toEqual(['L2', 'L4']);
    expect(await provider.entries(ask('zzz'))).toEqual([]);
  });

  test('reads every page, up to the catalog limit', async () => {
    const many = Array.from({ length: 450 }, (_, index) => loop(index + 1, `Loop ${index + 1}`, 'on'));
    const entries = await loopReferenceProvider(() => listing(many, 100)).entries(ask());
    expect(entries).toHaveLength(referenceCatalogLimit('~'));
  });

  test('with the loops half off, the menu is empty and is no error', async () => {
    expect(await loopReferenceProvider(() => undefined).entries(ask())).toEqual([]);
  });
});

describe('Loops takes the `~` menu with Conversation as an optional use', () => {
  test('the manifest takes reference.catalog keyed `~`, and Conversation is a use, not a need', () => {
    expect(
      manifest.hooks?.takes?.some(
        (take: { hook: { name: string }; key?: string }) =>
          take.hook.name === ReferenceCatalog.name && take.key === '~',
      ),
    ).toBe(true);
    expect(Object.keys(manifest.needs ?? {})).not.toContain('conversation');
  });

  test('with Conversation on, the kernel plans Loops as the `~` provider; with it absent, nobody is asked', () => {
    const on = HookEngine.plan([conversationOffering, manifest], silent, never);
    expect(on.refusals.filter(refusal => refusal.plugins.includes('loops'))).toEqual([]);
    expect(on.engine.providerPlugin(ReferenceCatalog, '~')).toBe('loops');
    const off = HookEngine.plan([manifest], silent, never);
    expect(off.engine.providerPlugin(ReferenceCatalog, '~')).toBeUndefined();
  });
});
