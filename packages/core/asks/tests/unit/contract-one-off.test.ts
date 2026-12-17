import { expect, test } from 'bun:test';
import { type OneOffAsks, closeRequest, oneOffKey, oneOffProducerKey, openRequests } from '../../contract/v2/index.ts';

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
