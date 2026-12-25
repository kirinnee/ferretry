import { describe, expect, test } from 'bun:test';
import {
  AskFindQuerySchema,
  type OneOffAsks,
  RequestLine,
  closeRequest,
  closeTwin,
  decodeCursor,
  encodeCursor,
  oneOffKey,
  oneOffProducerKey,
  openRequests,
  queryHash,
  sweepRequests,
} from '../../contract/v2/index.ts';
import { StubAsksV2Store, withOneOff } from '../../contract/testing/v2.ts';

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

/** A step the test releases by hand, so two queued steps can be seen to wait for each other. */
const gate = () => {
  let open: () => void = () => undefined;
  const opened = new Promise<void>(resolve => (open = resolve));
  return { opened, open };
};

test('a raise, an end and a sweep of one key run one at a time, in the order they were asked', async () => {
  const line = new RequestLine();
  const order: string[] = [];
  const hold = gate();
  const raising = line.raise('k', async () => {
    order.push('raise:start');
    await hold.opened;
    order.push('raise:end');
    return 'made';
  });
  const ending = line.end('k', async () => void order.push('end'));
  const sweeping = line.sweep(
    'k',
    () => {
      order.push('live?');
      return false;
    },
    async () => void order.push('sweep-close'),
  );
  await Promise.resolve();
  expect(order).toEqual(['raise:start']);
  hold.open();
  expect(await raising).toBe('made');
  await ending;
  // the sweep was asked after the raise ran: this line holds that raise's request until it is ended, and the end came first
  expect(await sweeping).toBe(true);
  expect(order).toEqual(['raise:start', 'raise:end', 'end', 'live?', 'sweep-close']);
});

test('a raise of a key while its sweep is queued cancels the sweep; a key is live when its producer says so at close time', async () => {
  const line = new RequestLine();
  const hold = gate();
  const closes: string[] = [];
  // a long step ahead of the sweep, so the sweep is queued, not running, when the raise comes
  const ahead = line.end('k', async () => await hold.opened);
  const sweeping = line.sweep(
    'k',
    () => false,
    async () => void closes.push('sweep'),
  );
  const raising = line.raise('k', async () => 'raised');
  hold.open();
  await ahead;
  expect(await raising).toBe('raised');
  expect(await sweeping).toBe(false);
  expect(closes).toEqual([]);

  // asked when its turn comes: the producer's own set, read then
  let held = false;
  const late = new RequestLine();
  const blocker = gate();
  const first = late.end('j', async () => await blocker.opened);
  const second = late.sweep(
    'j',
    () => held,
    async () => void closes.push('late'),
  );
  held = true;
  blocker.open();
  await first;
  expect(await second).toBe(false);
  held = false;
  expect(
    await late.sweep(
      'j',
      async () => held,
      async () => void closes.push('late'),
    ),
  ).toBe(true);
  expect(closes).toEqual(['late']);
});

test('a line that holds raises keeps a raised request live until it is ended, and lets go of one that was never made', async () => {
  const line = new RequestLine({ holdsRaises: true });
  const closes: string[] = [];
  const sweep = async (key: string) =>
    await line.sweep(
      key,
      () => false,
      async () => void closes.push(key),
    );
  await line.raise('made', async () => 'ok');
  await line.raise(
    'refused',
    async () => 'no',
    result => result === 'ok',
  );
  await line.raise('threw', async () => Promise.reject(new Error('down'))).catch(() => undefined);
  expect([await sweep('made'), await sweep('refused'), await sweep('threw'), await sweep('never')]).toEqual([
    false,
    true,
    true,
    true,
  ]);
  await line.end('made', async () => undefined);
  expect(await sweep('made')).toBe(true);
  expect(closes).toEqual(['refused', 'threw', 'never', 'made']);
  // an end that came BEFORE a later raise does not let that raise go
  const again = new RequestLine({ holdsRaises: true });
  const hold = gate();
  const ended = again.end('k', async () => await hold.opened);
  const raised = again.raise('k', async () => 'ok');
  hold.open();
  await Promise.all([ended, raised]);
  expect(
    await again.sweep(
      'k',
      () => false,
      async () => void closes.push('again'),
    ),
  ).toBe(false);
});

test('a failing step fails its own caller only; the next step of the key still runs', async () => {
  const line = new RequestLine();
  await expect(line.end('k', async () => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
  expect(await line.end('k', async () => 'after')).toBe('after');
  await expect(
    line.sweep(
      'k',
      () => false,
      async () => Promise.reject(new Error('close failed')),
    ),
  ).rejects.toThrow('close failed');
  expect(await line.end('k', async () => 'still')).toBe('still');
});

test('a restart sweep lists the open requests and closes each in its key queue, only when the producer says it is not live', async () => {
  const closed: string[] = [];
  const asks = {
    find: async (query: { keyPrefix?: string; key?: string }) => {
      if (query.key !== undefined)
        return { rows: query.key.startsWith('oneoff:') ? [] : [{ id: 'A1' }], next: null } as never;
      return { rows: query.keyPrefix === 'p.k:' ? [{ id: 'A1' }, { id: 'A2' }] : [], next: null } as never;
    },
    show: async (id: string) => ({ id, raiseKey: `p.k:${id}` }) as never,
    close: async (id: string) => void closed.push(id),
  };
  const line = new RequestLine();
  await sweepRequests(
    asks as never,
    line,
    'p.k:',
    ['notice'],
    request => request.key === 'p.k:A2',
    { reason: 'withdrawn' },
    request => `sweep:${request.id}`,
  );
  expect(closed).toEqual(['A1']);
});

test('a cursor of one key-prefix walk is refused by another walk', () => {
  const query = (keyPrefix?: string) =>
    AskFindQuerySchema.parse({ state: ['open'], limit: 50, ...(keyPrefix === undefined ? {} : { keyPrefix }) });
  const cursor = encodeCursor({ h: queryHash(query('a.b:')), k: 'x', id: 'A1' });
  expect(decodeCursor(cursor, queryHash(query('a.b:')))).toBeDefined();
  expect(decodeCursor(cursor, queryHash(query('c.d:')))).toBeUndefined();
  expect(decodeCursor(cursor, queryHash(query()))).toBeUndefined();
});

test('a raise of a key that arrives while its sweep awaits the producer’s liveness answer cancels the close, on either answer', async () => {
  for (const answer of [false, true]) {
    // Arrange: the sweep's turn has come and the producer's read is paused
    const line = new RequestLine();
    let release = (): void => undefined;
    const paused = new Promise<void>(resolve => {
      release = resolve;
    });
    let reading = (): void => undefined;
    const started = new Promise<void>(resolve => {
      reading = resolve;
    });
    const closed: string[] = [];
    const sweeping = line.sweep(
      'p.k:1',
      async () => {
        reading();
        await paused;
        return answer;
      },
      async () => void closed.push('closed'),
    );
    await started;

    // Act: a raise of the same key comes while the read is awaited, then the read answers
    const raising = line.raise('p.k:1', async () => 'raised');
    release();

    // Assert: the close never started and the raise ran after the sweep
    expect(await sweeping).toBe(false);
    expect(await raising).toBe('raised');
    expect(closed).toEqual([]);
  }
});

test('a request this line holds is not closed even when the key was not held when the sweep began and was raised during its read', async () => {
  const line = new RequestLine({ holdsRaises: true });
  let release = (): void => undefined;
  const paused = new Promise<void>(resolve => {
    release = resolve;
  });
  let reading = (): void => undefined;
  const started = new Promise<void>(resolve => {
    reading = resolve;
  });
  const closed: string[] = [];
  const sweeping = line.sweep(
    'p.k:2',
    async () => {
      reading();
      await paused;
      return false;
    },
    async () => void closed.push('closed'),
  );
  await started;
  const raising = line.raise('p.k:2', async () => 'raised');
  release();
  expect(await sweeping).toBe(false);
  await raising;
  expect(closed).toEqual([]);
});

describe('closeTwin: a request is said once', () => {
  const KEY = 'accounts.phone-approval:pa_1';
  /** The state an older build left: a request and the small agenda it made beside it. */
  const pair = async () => {
    const asks = withOneOff(new StubAsksV2Store().view('accounts'));
    const own = await asks.raise(
      { kind: 'notice', title: 'Willow wants to sign in', why: 'Approve it on your phone.', raisedBy: 'daemon' },
      { requestId: 'raise-1', raiseKey: KEY },
    );
    await asks.oneOff?.({ key: KEY, title: 'Willow wants to sign in', premise: 'Approve it.', after: 'It ends.' });
    const open = async () =>
      (await asks.find({ state: ['open'], type: ['agenda', 'notice'], limit: 50 })).rows.map(row => row.id);
    return { asks, own, open };
  };

  test('it closes the agenda beside an open request, once, and does not touch the request', async () => {
    const w = await pair();
    const before = await w.asks.show(w.own);
    expect(await w.open()).toHaveLength(2);
    expect(await closeTwin(w.asks, KEY)).toBe(true);
    expect(await w.open()).toEqual([w.own]);
    expect(await w.asks.show(w.own)).toEqual(before);
    expect(await closeTwin(w.asks, KEY)).toBe(false);
    expect(await w.open()).toEqual([w.own]);
  });

  test('the twin stays while it is the only one that says it: the request is over, or cannot be read', async () => {
    const over = await pair();
    await over.asks.close(over.own, { reason: 'dismissed' }, { requestId: 'over-1' });
    expect(await closeTwin(over.asks, KEY)).toBe(false);
    expect(await over.open()).toHaveLength(1);

    const unread = await pair();
    const asks: OneOffAsks = {
      find: unread.asks.find.bind(unread.asks),
      close: unread.asks.close.bind(unread.asks),
      show: async () => undefined,
    };
    expect(await closeTwin(asks, KEY)).toBe(false);
    // the request can be read, the twin cannot
    const half = async (id: Parameters<OneOffAsks['show']>[0]) =>
      id === unread.own ? await unread.asks.show(id) : undefined;
    expect(await closeTwin({ ...asks, show: half }, KEY)).toBe(false);
    expect(await closeTwin({ ...asks, find: async () => await Promise.reject(new Error('down')) }, KEY)).toBe(false);
    expect(await unread.open()).toHaveLength(2);
  });
});
