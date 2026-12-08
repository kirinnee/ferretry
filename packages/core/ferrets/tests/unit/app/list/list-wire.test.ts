import { describe, expect, it } from 'bun:test';
import { memoryHeldStore } from '@ferretry/kernel/manifest';
import { peekFerretList, readFerretList, UNREADABLE_LIST } from '../../../../app/features/list/list-wire.ts';
import type { LiveFerretsClient } from '../../../../app/lib/client.ts';
import { ferretSummary } from '../header/support.ts';

type Conditional = NonNullable<LiveFerretsClient['conditional']>;

const KEPT = (route: string): boolean => route === 'GET /v1/ferrets';

describe('reading the ferret list', () => {
  it('reads GET /v1/ferrets through call when the client has no conditional read', async () => {
    const client: LiveFerretsClient = { call: (async () => [ferretSummary('a')]) as LiveFerretsClient['call'] };
    expect(await readFerretList(client)).toEqual([ferretSummary('a')]);
  });

  it('an element that does not parse fails the whole read in words', async () => {
    const client: LiveFerretsClient = { call: (async () => [ferretSummary('a'), { id: 'x' }]) as never };
    await expect(readFerretList(client)).rejects.toThrow(UNREADABLE_LIST);
    const notAList: LiveFerretsClient = { call: (async () => ({})) as never };
    await expect(readFerretList(notAList)).rejects.toThrow(UNREADABLE_LIST);
  });

  it('sends the etag the store holds, keeps the held rows on a 304 and takes a new body on a 200', async () => {
    const sent: unknown[] = [];
    let next: Awaited<ReturnType<Conditional>> = { status: 200, etag: '"e1"', body: [ferretSummary('a')] };
    const client: LiveFerretsClient = {
      call: (async () => []) as never,
      conditional: async (_key, _params, init) => {
        sent.push(init);
        return next;
      },
      heldStore: memoryHeldStore(),
      keeps: KEPT,
    };
    expect(await readFerretList(client)).toEqual([ferretSummary('a')]);
    next = { status: 304 };
    expect(await readFerretList(client)).toEqual([ferretSummary('a')]);
    expect(sent).toEqual([{}, { ifNoneMatch: '"e1"' }]);
    next = { status: 200, etag: '"e2"', body: [] };
    expect(await readFerretList(client)).toEqual([]);
  });

  it('a 304 with nothing held is not a list this page can read', async () => {
    const client: LiveFerretsClient = {
      call: (async () => []) as never,
      conditional: async () => ({ status: 304 }),
    };
    await expect(readFerretList(client)).rejects.toThrow();
  });

  it('the person’s own press reads plainly, with no validator, so the passkey prompt can open', async () => {
    const inits: unknown[] = [];
    const client: LiveFerretsClient = {
      call: (async (_route: string, init?: unknown) => {
        inits.push(init);
        return [ferretSummary('a')];
      }) as never,
      conditional: async () => ({ status: 304 }),
    };
    expect(await readFerretList(client, { quiet: false })).toEqual([ferretSummary('a')]);
    expect(inits).toEqual([{ quiet: false }]);
  });
});

describe('the list this device already holds', () => {
  const holding = (store = memoryHeldStore()): LiveFerretsClient => ({
    call: (async () => []) as never,
    conditional: async () => ({ status: 200, etag: '"e1"', body: [ferretSummary('a'), ferretSummary('b')] }),
    heldStore: store,
    keeps: KEPT,
  });

  it('is nothing before the first read, and the rows and the moment the store saved them after it', async () => {
    const client = holding();
    expect(await peekFerretList(client)).toBeUndefined();
    await readFerretList(client);
    const peeked = await peekFerretList(client);
    expect(peeked?.ferrets).toEqual([ferretSummary('a'), ferretSummary('b')]);
    expect(typeof peeked?.savedAt).toBe('number');
  });

  it('is nothing from a client that cannot ask conditionally', async () => {
    expect(await peekFerretList({ call: (async () => []) as never })).toBeUndefined();
  });

  it('does not draw a held body that is not a list of ferrets (any page on the origin can write a row)', async () => {
    const store = memoryHeldStore();
    const client = holding(store);
    await readFerretList(client);
    for (const body of [{}, 'text', [{ id: 'broken' }], [ferretSummary('a'), { id: 'x' }]]) {
      await store.put(JSON.stringify(['GET /v1/ferrets', [], [], []]), { etag: '"x"', body });
      expect(await peekFerretList(client)).toBeUndefined();
    }
  });
});
