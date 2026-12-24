import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { fakeBoard } from '@ferretry/plugin-board/contract/testing';
import type { BoardApi } from '@ferretry/plugin-board/contract';
import { TidyPlanSchema } from '../../contract/index.ts';
import { TidyService } from '../../daemon/lib/service.ts';

const ME = ferretId('lead');
const OTHER = ferretId('helper');

/** The fake board with every task read as an agent's, and each project's switch scripted. */
function board(on: readonly string[] = []): BoardApi {
  const inner = fakeBoard();
  return {
    ...inner,
    cards: async query => (await inner.cards(query)).map(task => ({ ...task, origin: 'agent' as const })),
    switchOf: async project => ({
      projectId: project as never,
      on: on.includes(project),
      setBy: 'default',
      setAt: null,
    }),
  };
}

async function setup(boardApi: BoardApi | undefined = board()) {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ME });
  ferrets.add({ id: OTHER, parent: ME, state: 'working' });
  const store = new StubAsksV2Store();
  const asks = store.view('board');
  const service = new TidyService({ ferrets, asks, board: () => boardApi });
  const makeTask = async (by: typeof ME | 'owner', title: string, assignee: typeof ME | null = null) => {
    const made = await (boardApi as BoardApi).create(by, {
      kind: 'feature',
      title,
      summary: '',
      ask: { text: 'do it', source: 'test' },
      premise: '',
      context: '',
      terms: [],
      brief: '',
      howToTest: '',
      parent: null,
      assignee,
      dependsOn: [],
      files: [],
      docs: [],
    });
    if (!made.ok) throw new Error(made.error.message);
    return made.value;
  };
  return { ferrets, asks, store, service, makeCard: makeTask };
}

describe('TidyService.plan', () => {
  test('drops the ferret’s own agent-asked card on a board that is off, and the plan parses as the wire', async () => {
    const { service, makeCard: makeTask } = await setup();
    const task = await makeTask(ME, 'Try a thing');
    const result = await service.plan(ME);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan.drop.map(d => d.id)).toEqual([task.id]);
    expect(TidyPlanSchema.safeParse(result.plan).success).toBe(true);
  });

  test('keeps a card whose board the switch says is on', async () => {
    const { service, makeCard: makeTask } = await setup(board(['unfiled']));
    await makeTask(ME, 'Wanted');
    const result = await service.plan(ME);
    expect(result.ok && result.plan.keep.map(k => k.code)).toEqual(['board-on']);
  });

  test('leaves out the cards of other ferrets', async () => {
    const { service, makeCard: makeTask } = await setup();
    await makeTask(OTHER, 'Not mine');
    const result = await service.plan(ME);
    expect(result.ok && [result.plan.drop, result.plan.keep]).toEqual([[], []]);
  });

  test('keeps a card a working ferret is assigned to, and drops it once that ferret has stopped', async () => {
    const base = board();
    const { makeCard: makeTask, ferrets } = await setup(base);
    const task = await makeTask(ME, 'Handed over');
    // the fake board keeps assignee null: hand it over through a board that reports the assignee
    const handed: BoardApi = {
      ...base,
      cards: async query => (await base.cards(query)).map(each => ({ ...each, assignee: OTHER })),
    };
    const live = await new TidyService({
      ferrets,
      asks: new StubAsksV2Store().view('board'),
      board: () => handed,
    }).plan(ME);
    expect(live.ok && live.plan.keep.map(k => k.code)).toEqual(['assigned-to-live-ferret']);
    ferrets.setState(OTHER, 'stopped');
    const gone = await new TidyService({
      ferrets,
      asks: new StubAsksV2Store().view('board'),
      board: () => handed,
    }).plan(ME);
    expect(gone.ok && gone.plan.drop.map(d => d.id)).toEqual([task.id]);
  });

  test('keeps a card an open gate ask names', async () => {
    const { service, makeCard: makeTask, asks } = await setup();
    const task = await makeTask(ME, 'Gated');
    await asks.raise(
      {
        kind: 'yesno',
        title: 'Merge?',
        why: 'ready',
        about: { kind: 'task', ref: task.id as never },
        from: ME,
        raisedBy: 'daemon',
      },
      { requestId: 'gate-1', raiseKey: `${task.id}:gate` },
    );
    const result = await service.plan(ME);
    expect(result.ok && result.plan.keep.map(k => k.code)).toEqual(['waiting-at-gate', 'gate']);
  });

  test('plans the ferret’s own asks: a task closes, a question stays', async () => {
    const { service, store } = await setup();
    const raise = (entry: string, kind: 'task' | 'yesno') =>
      store.view(ME).raise(
        {
          kind,
          ...(kind === 'yesno' ? {} : {}),
          title: entry,
          why: 'w',
          from: ME,
          raisedBy: 'agent',
        },
        { requestId: entry, by: ME },
      );
    await raise('track', 'task');
    await raise('question', 'yesno');
    const result = await service.plan(ME);
    expect(result.ok && result.plan.close.map(c => c.subject)).toEqual(['track']);
    expect(result.ok && result.plan.keep.map(k => k.code)).toEqual(['needs-owner']);
  });

  test('leaves a closed ask out of the plan', async () => {
    const { service, store } = await setup();
    const ref = await store
      .view(ME)
      .raise({ kind: 'task', title: 'track', why: 'w', from: ME, raisedBy: 'agent' }, { requestId: 'track', by: ME });
    await store.view(ME).close(ref, { reason: 'withdrawn' }, { requestId: 'close-track', by: ME });
    const result = await service.plan(ME);
    expect(result.ok && [result.plan.close, result.plan.keep]).toEqual([[], []]);
  });

  test('leaves the cards out of a helper’s plan', async () => {
    const { service, makeCard: makeTask } = await setup();
    await makeTask(OTHER, 'Helper card');
    const result = await service.plan(OTHER);
    expect(result.ok && [result.plan.helper, result.plan.drop]).toEqual([true, []]);
  });

  test('says so when the board is off', async () => {
    const { service } = await setup();
    const none = new TidyService({
      ferrets: new FakeFerrets(),
      asks: new StubAsksV2Store().view('board'),
      board: () => undefined,
    });
    expect(await none.plan(ME)).toEqual({
      ok: false,
      message: 'the board is not running, so there is no task to read',
    });
    expect(service).toBeDefined();
  });

  test('says so when the asks cannot be read', async () => {
    const asks = {
      find: async () => {
        throw new Error('asks are damaged');
      },
      show: async () => undefined,
      close: async () => {},
    };
    const result = await new TidyService({ ferrets: new FakeFerrets(), asks, board: () => board() }).plan(ME);
    expect(result).toEqual({ ok: false, message: 'asks are damaged' });
  });

  test('close: an ask that is missing, another ferret’s, or not open is refused; a failing close says so', async () => {
    const { store, asks } = await setup();
    const service = new TidyService({ ferrets: new FakeFerrets(), asks: store.view('tidy'), board: () => undefined });
    const mine = await store
      .view(ME)
      .raise({ kind: 'task', title: 'track', why: 'w', from: ME, raisedBy: 'agent' }, { requestId: 'c1', by: ME });
    const theirs = await store
      .view(OTHER)
      .raise(
        { kind: 'task', title: 'other', why: 'w', from: OTHER, raisedBy: 'agent' },
        { requestId: 'c2', by: OTHER },
      );
    expect(await service.close(ME, 'A99999' as never, undefined, ME)).toMatchObject({
      ok: false,
      reason: 'not-closeable',
    });
    expect(await service.close(ME, theirs, undefined, ME)).toMatchObject({ ok: false, reason: 'not-closeable' });
    expect(await service.close(ME, mine, 'done', ME)).toEqual({ ok: true });
    expect(await service.close(ME, mine, undefined, ME)).toEqual({ ok: true });
    const broken = new TidyService({
      ferrets: new FakeFerrets(),
      asks: {
        ...asks,
        find: asks.find.bind(asks),
        show: async () => {
          throw new Error('asks are damaged');
        },
        close: async () => {},
      },
      board: () => undefined,
    });
    expect(await broken.close(ME, mine, undefined, ME)).toEqual({
      ok: false,
      reason: 'unavailable',
      message: 'asks are damaged',
    });
  });

  test('close: a retried close of an ask this same request already withdrew is ok; one someone else closed is still refused', async () => {
    const { store } = await setup();
    const service = new TidyService({ ferrets: new FakeFerrets(), asks: store.view('tidy'), board: () => undefined });
    const raise = (requestId: string) =>
      store
        .view(ME)
        .raise({ kind: 'task', title: requestId, why: 'w', from: ME, raisedBy: 'agent' }, { requestId, by: ME });
    const mine = await raise('r-mine');
    expect(await service.close(ME, mine, 'done', ME)).toEqual({ ok: true });
    // the first response was lost: the same close again answers ok, and closes nothing twice
    expect(await service.close(ME, mine, 'done', ME)).toEqual({ ok: true });
    const dismissed = await raise('r-dismissed');
    await store.view('agenda').close(dismissed, { reason: 'dismissed' }, { requestId: 'd1', by: 'host' });
    expect(await service.close(ME, dismissed, undefined, ME)).toMatchObject({ ok: false, reason: 'not-closeable' });
    const expired = await raise('r-expired');
    await store.view(ME).close(expired, { reason: 'expired' }, { requestId: 'e1', by: ME });
    expect(await service.close(ME, expired, undefined, ME)).toMatchObject({ ok: false, reason: 'not-closeable' });
  });

  test('a store that ignores the state filter cannot make a closed ask part of the plan; gates are read across pages', async () => {
    const { store, board: _unused } = { store: new StubAsksV2Store(), board: undefined };
    const view = store.view(ME);
    await view.raise(
      { kind: 'task', title: 'open', why: 'w', from: ME, raisedBy: 'agent' },
      { requestId: 'p1', by: ME },
    );
    const [row] = (await view.find({ state: ['open'] })).rows;
    const closed = { ...row!, id: 'A7' as never, state: 'dismissed' as const };
    let read = 0;
    const asks = {
      find: async (query: { in?: string }) => {
        const own = query.in !== 'machine';
        if (!own) read++;
        return {
          v: 1 as const,
          entity: 'ask',
          version: 1,
          indexedAt: '',
          rows: own ? [closed, row!] : [],
          next: own || read > 1 ? null : 'page-2',
        };
      },
      show: async () => undefined,
      close: async () => {},
    };
    const result = await new TidyService({ ferrets: new FakeFerrets(), asks, board: () => board() }).plan(ME);
    expect(result.ok && result.plan.close.map(close => close.id)).toEqual([row!.id]);
    expect(read).toBeGreaterThanOrEqual(2);
  });
});

describe('TidyService.plan: a finished item waits for the owner’s Got it', () => {
  const notice = (id: string, title: string) =>
    ({ id, title, type: 'notice', raisedBy: 'agent', from: ME, state: 'open' }) as never;
  const serviceWith = async (finishedAmong: ((refs: readonly string[]) => Promise<readonly string[]>) | undefined) => {
    const { ferrets } = await setup();
    const rows = [notice('A7', 'Result is in'), notice('A8', 'Another note')];
    const asks = {
      find: async () => ({ rows }),
      show: async () => undefined,
      close: async () => undefined,
      ...(finishedAmong === undefined ? {} : { finishedAmong }),
    } as never;
    return new TidyService({ ferrets, asks, board: () => board() });
  };
  const keeps = (result: Awaited<ReturnType<TidyService['plan']>>): string[] =>
    result.ok ? result.plan.keep.map(k => `${(k as { id: string }).id}:${k.code}`) : [];

  test('an own open notice the Asks port names as finished is KEPT with the finished code; the other is judged as before', async () => {
    const asked: string[][] = [];
    const service = await serviceWith(async refs => {
      asked.push([...refs]);
      return refs.filter(ref => ref === 'A7');
    });
    const result = await service.plan(ME);
    expect(asked).toEqual([['A7', 'A8']]);
    expect(keeps(result)).toContain('A7:finished');
    expect(keeps(result)).not.toContain('A8:finished');
  });

  test('an Asks port with no finishedAmong breaks nothing: no item is finished', async () => {
    const result = await (await serviceWith(undefined)).plan(ME);
    expect(result.ok).toBe(true);
    expect(keeps(result).some(entry => entry.endsWith(':finished'))).toBe(false);
  });
});
