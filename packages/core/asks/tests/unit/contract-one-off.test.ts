import { expect, test } from 'bun:test';
import {
  AskFindQuerySchema,
  type OneOffAsks,
  SweepLine,
  askCutoff,
  closeRequest,
  decodeCursor,
  encodeCursor,
  oneOffKey,
  oneOffProducerKey,
  openRequests,
  queryHash,
} from '../../contract/v2/index.ts';

test('the key of a one-off request spells the producer’s key out, and reads back from it', () => {
  expect(oneOffKey('accounts.phone-approval:pa_1')).toBe('oneoff:accounts.phone-approval:pa_1');
  expect(oneOffProducerKey(oneOffKey('accounts.phone-approval:pa_1'))).toBe('accounts.phone-approval:pa_1');
  expect(oneOffProducerKey('accounts.phone-approval:pa_1')).toBeUndefined();
  expect(oneOffProducerKey(undefined)).toBeUndefined();
});

test('the open requests of a producer are drained page by page, each hit read for its key, one entry per producer key', async () => {
  const keys: Record<string, { id: string; raiseKey?: string; from?: string } | undefined> = {
    A1: { id: 'A1', raiseKey: 'p.k:1', from: 'f1' },
    A2: { id: 'A2', raiseKey: 'p.k:2' },
    A3: undefined,
    A4: { id: 'A4' },
    A5: { id: 'A5', raiseKey: 'oneoff:p.k:1' },
  };
  const queries: { keyPrefix?: string; cursor?: string; type?: readonly string[] }[] = [];
  const pages: Record<string, { rows: { id: string }[]; next: string | null }[]> = {
    'p.k:': [
      { rows: [{ id: 'A1' }, { id: 'A3' }], next: 'more' },
      { rows: [{ id: 'A2' }, { id: 'A4' }], next: null },
    ],
    'oneoff:p.k:': [{ rows: [{ id: 'A5' }], next: null }],
  };
  const taken: Record<string, number> = {};
  const asks = {
    find: async (query: { keyPrefix?: string; cursor?: string; type?: readonly string[] }) => {
      queries.push(query);
      const prefix = query.keyPrefix as string;
      const at = taken[prefix] ?? 0;
      taken[prefix] = at + 1;
      return pages[prefix]?.[at] as never;
    },
    show: async (id: string) => keys[id] as never,
  };

  const found = await openRequests(asks as never, 'p.k:', ['notice']);

  // the ask found first wins over the agenda made for it; an ask with no key, and one that cannot be read, are not requests
  expect(found).toEqual([
    { id: 'A1', key: 'p.k:1', ferret: 'f1' },
    { id: 'A2', key: 'p.k:2', ferret: '' },
  ] as never);
  expect(queries.map(query => [query.keyPrefix, query.cursor, query.type])).toEqual([
    ['p.k:', undefined, ['notice']],
    ['p.k:', 'more', ['notice']],
    ['oneoff:p.k:', undefined, undefined],
  ]);
});

test('ending a request closes whichever halves are open by their keys, and never throws', async () => {
  const closed: [string, string, string][] = [];
  const asks: OneOffAsks = {
    find: async query =>
      (query.key === 'p.k:1'
        ? { rows: [{ id: 'A1' }], next: null }
        : query.key === 'oneoff:p.k:1'
          ? { rows: [{ id: 'A2' }], next: null }
          : Promise.reject(new Error('down'))) as never,
    show: async () => undefined,
    close: async (id, input, meta) => {
      closed.push([id, input.reason, meta.requestId]);
      if (id === 'A2') throw new Error('already closed');
    },
  };
  await closeRequest(asks, 'p.k:1', { reason: 'withdrawn', note: 'n' }, 'close:7');
  expect(closed).toEqual([
    ['A1', 'withdrawn', 'close:7:ask'],
    ['A2', 'withdrawn', 'close:7:agenda'],
  ]);
  // a lookup that fails closes nothing and says nothing
  await closeRequest(asks, 'p.k:2', { reason: 'withdrawn' }, 'close:8');
  expect(closed).toHaveLength(2);
});

test('the line is the highest ask number in any state, and a request with a half raised after it is not listed', async () => {
  const highest: Record<string, string | undefined> = {
    open: 'A7',
    answered: 'A12',
    dismissed: undefined,
    archived: 'A3',
  };
  const asks = {
    find: async (query: { state?: readonly string[]; keyPrefix?: string }) =>
      query.keyPrefix === undefined
        ? ({
            rows:
              highest[(query.state as string[])[0] as string] === undefined
                ? []
                : [{ id: highest[(query.state as string[])[0] as string] }],
          } as never)
        : ({
            rows: query.keyPrefix.startsWith('oneoff:') ? [{ id: 'A14' }] : [{ id: 'A5' }, { id: 'A6' }, { id: 'A13' }],
            next: null,
          } as never),
    show: async (id: string) => ({ id, raiseKey: id === 'A14' ? 'oneoff:p.k:1' : `p.k:${id}`, from: 'f' }) as never,
  };
  expect(await askCutoff(asks as never)).toBe(12);
  // A5 and A6 existed at the line, A13 was raised after it; the agenda A14 is a request of its own key
  expect((await openRequests(asks as never, 'p.k:', ['notice'], 12)).map(found => found.id as string)).toEqual([
    'A5',
    'A6',
  ]);
  // with no line, everything found is listed (the old behaviour)
  expect((await openRequests(asks as never, 'p.k:', ['notice'])).map(found => found.id as string)).toEqual([
    'A5',
    'A6',
    'A13',
    'A14',
  ]);
  // a nothing-yet machine has the line at 0
  expect(await askCutoff({ find: async () => ({ rows: [] }) } as never)).toBe(0);
});

test('a producer draws its line once, when it is built, and draws it again at the sweep if it could not then', async () => {
  let at = 3;
  let fail = true;
  const find = async (query: { state: readonly string[] }) => {
    if (fail) throw new Error('not ready');
    return { rows: query.state[0] === 'open' ? [{ id: `A${at}` }] : [] } as never;
  };
  const line = new SweepLine({ find } as never);
  at = 9;
  fail = false;
  // the first draw failed: the line is drawn when asked
  expect(await line.cutoff()).toBe(9);
  const built = new SweepLine({ find } as never);
  at = 20;
  // drawn at build, not at the sweep: what was raised since is above it
  expect(await built.cutoff()).toBe(9);
});

test('a key half raised after the line keeps the whole request out of the sweep', async () => {
  const asks = {
    find: async (query: { keyPrefix: string }) =>
      ({ rows: query.keyPrefix.startsWith('oneoff:') ? [{ id: 'A30' }] : [{ id: 'A4' }], next: null }) as never,
    show: async (id: string) => ({ id, raiseKey: id === 'A30' ? 'oneoff:p.k:1' : 'p.k:1' }) as never,
  };
  expect(await openRequests(asks as never, 'p.k:', ['notice'], 10)).toEqual([]);
  expect(await openRequests(asks as never, 'p.k:', ['notice'], 40)).toHaveLength(1);
});

test('a cursor of one key-prefix walk is refused by another walk', () => {
  const query = (keyPrefix?: string) =>
    AskFindQuerySchema.parse({ state: ['open'], limit: 50, ...(keyPrefix === undefined ? {} : { keyPrefix }) });
  const cursor = encodeCursor({ h: queryHash(query('a.b:')), k: 'x', id: 'A1' });
  expect(decodeCursor(cursor, queryHash(query('a.b:')))).toBeDefined();
  expect(decodeCursor(cursor, queryHash(query('c.d:')))).toBeUndefined();
  expect(decodeCursor(cursor, queryHash(query()))).toBeUndefined();
});
