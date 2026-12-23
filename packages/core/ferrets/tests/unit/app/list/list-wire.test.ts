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

describe('one read of the list at a time', () => {
  /** A client whose every conditional read waits until the test answers it: the order of the requests is the test's. */
  const held = () => {
    const out: ((answer: Awaited<ReturnType<Conditional>>) => void)[] = [];
    const client: LiveFerretsClient = {
      call: (async () => []) as never,
      conditional: () =>
        new Promise(resolve => {
          out.push(resolve);
        }),
      heldStore: memoryHeldStore(),
      keeps: KEPT,
    };
    return { client, out };
  };
  const body = (n: string): Awaited<ReturnType<Conditional>> => ({
    status: 200,
    etag: `"${n}"`,
    body: [ferretSummary(n)],
  });
  const turn = async (): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, 5));
  };

  it('is shared: the card and the side list that ask while a read is out make ONE request', async () => {
    const { client, out } = held();
    const card = readFerretList(client);
    await turn();
    const side = readFerretList(client);
    await turn();
    expect(out).toHaveLength(1);
    out[0]?.(body('a'));
    expect(await card).toEqual([ferretSummary('a')]);
    expect(await side).toEqual([ferretSummary('a')]);
  });

  it('is never joined by a reader that was told of a change: it gets a read that began after it', async () => {
    const { client, out } = held();
    const card = readFerretList(client); // the card opens and reads
    await turn();
    // ferrets.changed arrives: the side list re-reads and must not take the answer of the read that began before it
    const told = readFerretList(client, {}, { fresh: true });
    await turn();
    expect(out).toHaveLength(1);
    out[0]?.(body('old'));
    expect(await card).toEqual([ferretSummary('old')]);
    await turn();
    expect(out).toHaveLength(2);
    out[1]?.(body('new'));
    expect(await told).toEqual([ferretSummary('new')]);
  });

  it('lets two readers that were both told share the one read that begins after the change', async () => {
    const { client, out } = held();
    const first = readFerretList(client);
    await turn();
    const a = readFerretList(client, {}, { fresh: true });
    const b = readFerretList(client, {}, { fresh: true });
    out[0]?.(body('old'));
    await first;
    await turn();
    expect(out).toHaveLength(2);
    out[1]?.(body('new'));
    expect(await a).toEqual([ferretSummary('new')]);
    expect(await b).toEqual([ferretSummary('new')]);
  });
});
