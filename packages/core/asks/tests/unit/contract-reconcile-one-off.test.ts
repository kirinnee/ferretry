import { expect, test } from 'bun:test';
import { RequestLine, reconcileOneOff, oneOffRows, type DesiredOneOff } from '../../contract/v2/index.ts';
import { StubAsksV2Store, withOneOff } from '../../contract/testing/v2.ts';

const family = (key: string) => (key.startsWith('probe:') ? 'probe:request' : undefined);
const desired = (generation = 0): DesiredOneOff => ({
  key: `probe:request:${generation}`,
  input: { kind: 'notice', title: 'Code', why: 'Type it', raisedBy: 'daemon' },
});

test('the generic reconciler raises the missing card alone, closes old generations and orphans, leaves what an older build made beside the card (an ordinary item), and is idempotent', async () => {
  const asks = withOneOff(new StubAsksV2Store().view('producer'));
  const line = new RequestLine();
  const reconcile = async (current: DesiredOneOff | undefined) =>
    await line.reconcile(
      'probe:request',
      async () => current,
      async (value, cancelled) => {
        await reconcileOneOff(asks, 'probe:request', family, value, cancelled);
      },
    );
  await reconcile(desired());
  expect(await oneOffRows(asks, 'probe:')).toHaveLength(1);
  // an older build made a small agenda beside the card: the pass over the SAME card leaves both (the small one is an ordinary item)
  await asks.oneOff?.({ key: 'probe:request:0', title: 'Code', premise: 'Type it', after: 'Nothing until typed.' });
  expect(await oneOffRows(asks, 'probe:')).toHaveLength(2);
  await reconcile(desired());
  expect(await oneOffRows(asks, 'probe:')).toHaveLength(2);
  await reconcile(desired(1));
  expect((await oneOffRows(asks, 'probe:')).map(row => row.key)).toEqual(['probe:request:1']);
  const before = await asks.find({ state: ['open'], limit: 200 });
  await reconcile(desired(1));
  expect(await asks.find({ state: ['open'], limit: 200 })).toEqual(before);
  await reconcile(undefined);
  expect(await oneOffRows(asks, 'probe:')).toEqual([]);
});

test('the generic line cancels a stale desired-state read when a raise arrives, and runs again after read failure', async () => {
  const line = new RequestLine();
  const read = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let applied = 0;
  const reconciling = line.reconcile(
    'key',
    async () => {
      entered.resolve();
      await read.promise;
      return undefined;
    },
    async () => {
      applied += 1;
    },
  );
  await entered.promise;
  const raising = line.raise('key', async () => {
    applied += 10;
  });
  read.resolve();
  await Promise.all([reconciling, raising]);
  expect(applied).toBe(10);
  const failure = await line
    .reconcile(
      'key',
      async () => {
        throw new Error('unreadable producer');
      },
      async () => {
        applied += 1;
      },
    )
    .catch(error => error);
  expect(failure.message).toBe('unreadable producer');
  await line.reconcile(
    'key',
    async () => undefined,
    async () => {
      applied += 1;
    },
  );
  expect(applied).toBe(11);
});

test('a raise while the reconciler reads actual Asks rows also cancels the close', async () => {
  const base = withOneOff(new StubAsksV2Store().view('producer'));
  const id = await reconcileOneOff(base, 'probe:request', family, desired());
  const reading = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let pause = true;
  const asks = {
    raise: base.raise.bind(base),
    close: base.close.bind(base),
    show: base.show.bind(base),
    oneOff: base.oneOff,
    find: async (query: Parameters<typeof base.find>[0]) => {
      const page = await base.find(query);
      if (pause && query.keyPrefix !== undefined) {
        pause = false;
        reading.resolve();
        await resume.promise;
      }
      return page;
    },
  };
  const line = new RequestLine();
  const sweeping = line.reconcile(
    'probe:request',
    async () => undefined,
    async (value, cancelled) => {
      await reconcileOneOff(asks, 'probe:request', family, value, cancelled);
    },
  );
  await reading.promise;
  const raising = line.raise(
    'probe:request',
    async () => await reconcileOneOff(base, 'probe:request', family, desired()),
  );
  resume.resolve();
  await sweeping;
  expect(await raising).toBe(id);
  expect((await oneOffRows(base, 'probe:')).length).toBe(1);
});

test('actual-row walks cover every page, ignore disappeared/unkeyed rows, and never touch a sibling key', async () => {
  const asks = withOneOff(new StubAsksV2Store().view('producer'));
  const sibling = await asks.raise(desired().input, { requestId: 'sibling', raiseKey: 'probe:requestsibling' });
  const current = await reconcileOneOff(
    asks,
    'probe:request',
    key => (key === 'probe:requestsibling' ? 'sibling' : family(key)),
    desired(),
  );
  expect((await asks.show(sibling))?.state).toBe('open');
  let page = 0;
  const walking = {
    find: async (query: Parameters<typeof asks.find>[0]) => {
      if (query.keyPrefix !== 'probe:') return { rows: [], next: null } as never;
      page += 1;
      return {
        rows: [{ id: current }, { id: 'A999' }, { id: sibling }],
        next: page === 1 ? 'next-page' : null,
      } as never;
    },
    show: async (id: Parameters<typeof asks.show>[0]) => (id === sibling ? ({ id } as never) : await asks.show(id)),
  };
  expect(await oneOffRows(walking, 'probe:')).toHaveLength(2);
});

test('a listing that never ends is read for at most 25 pages of each key prefix', async () => {
  let finds = 0;
  const endless = {
    find: async () => {
      finds += 1;
      return { rows: [{ id: 'A1' }], next: `page-${finds}` };
    },
    show: async () => ({
      id: 'A1',
      raiseKey: ['probe:x', 'oneoff:probe:x', 'oneoft:probe:x'][finds % 3],
      type: 'ask',
      version: 1,
    }),
  };
  const rows = await oneOffRows(endless as never, 'probe:');
  expect(finds).toBe(75);
  expect(rows).toHaveLength(75);
});
