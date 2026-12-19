import { expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { SPEND_DECISIONS } from '../../contract/index.ts';
import { answerCursor } from '@ferretry/core-asks/contract/v2';
import { approvalFor, catchUpAnswers, SpendLedger } from '../../daemon/lib/spend.ts';

const details = {
  tool: 'generate_image' as const,
  what: 'one picture',
  promptLabel: 'Prompt',
  ferret: 'f1',
  request: 'abcdef0123456789',
  receiptSequence: 0,
  cost: 1_200_000,
  model: 'flux-pro',
  threshold: 1_000_000,
  prompt: 'a fox',
};

const world = () => {
  const store = new StubAsksV2Store();
  const folder = new MemoryStateFolder();
  return {
    store,
    asks: store.view('create'),
    agenda: store.view('agenda'),
    // a "restart" is a new ledger over the same files
    ledger: () => new SpendLedger(folder.port([SPEND_DECISIONS])),
    records: async () => (await folder.port([SPEND_DECISIONS]).records(SPEND_DECISIONS)).records,
  };
};

test('exactly once: the same answer delivered twice (the feed read again, and after a restart) is applied once', async () => {
  const w = world();
  await approvalFor(w.asks, details, w.ledger());
  const [row] = (await w.asks.find({ state: ['open'] })).rows;
  await w.agenda.answer(row!.id, { effect: 'approve' }, { requestId: 'o1', by: 'host' });
  // the owner's client resends the same answer: the engine replays it, no second answer exists
  await w.agenda.answer(row!.id, { effect: 'approve' }, { requestId: 'o1', by: 'host' });
  expect((await w.asks.answers({})).rows).toHaveLength(1);
  for (let read = 0; read < 3; read++)
    expect(await approvalFor(w.asks, details, w.ledger())).toEqual({ kind: 'approved' });
  const approved = (await w.records()).filter(record => record.decision === 'approved');
  expect(approved).toHaveLength(1);
  expect(approved[0]?.answerId).toBe((await w.asks.answers({})).rows[0]?.answerId);
});

test('a raise retried (receipt lost) is a replay: one ask, even from a fresh ledger', async () => {
  const w = world();
  const first = await approvalFor(w.asks, details, w.ledger());
  expect(await approvalFor(w.asks, details, w.ledger())).toEqual(first);
  expect((await w.asks.find({ state: ['open'] })).rows).toHaveLength(1);
});

test('an approval that cannot be read raises one standing cancel task; the owner marking it done cancels the call', async () => {
  const w = world();
  const ledger = w.ledger();
  await approvalFor(w.asks, details, ledger);
  const flaky = new Proxy(w.asks, {
    get: (target, key) =>
      key === 'show'
        ? async () => Promise.reject(new Error('offline'))
        : ((target as never)[key] as () => unknown).bind(target),
  });
  const stuck = await approvalFor(flaky, details, ledger);
  expect(stuck.kind).toBe('unavailable');
  expect(await approvalFor(flaky, details, ledger)).toEqual(stuck);
  const tasks = (await w.asks.find({ type: ['task'], state: ['open'] })).rows;
  expect(tasks).toHaveLength(1);
  await w.agenda.ownerAction({ action: 'resolve', ask: tasks[0]!.id }, { requestId: 'cancel-1', by: 'host' });
  expect(await approvalFor(w.asks, details, ledger)).toEqual({ kind: 'declined' });
});

/** An asks view whose `show` and `close` can be made to fail, to play out a flaky daemon. */
const flaky = (asks: ReturnType<typeof world>['asks']) => {
  const broken = { show: false, close: false };
  const view = new Proxy(asks, {
    get: (target, key) => {
      if (key === 'show' && broken.show) return async () => Promise.reject(new Error('offline'));
      if (key === 'close' && broken.close) return async () => Promise.reject(new Error('close failed'));
      return ((target as never)[key] as () => unknown).bind(target);
    },
  });
  return { view, broken };
};

test('an owner dismissing the cancel task after a failed retirement is a cancel, not a retirement', async () => {
  const w = world();
  const ledger = w.ledger();
  const { view, broken } = flaky(w.asks);
  await approvalFor(view, details, ledger);
  const [original] = (await w.asks.find({ state: ['open'] })).rows;
  broken.show = true;
  expect((await approvalFor(view, details, ledger)).kind).toBe('unavailable');
  broken.show = false;
  const [cancel] = (await w.asks.find({ type: ['task'], state: ['open'] })).rows;
  await w.agenda.answer(original!.id, { effect: 'approve' }, { requestId: 'o1', by: 'host' });
  // the retirement close fails: nothing was cleared
  broken.close = true;
  await approvalFor(view, details, ledger).catch(() => undefined);
  broken.close = false;
  // the owner then dismisses the cancel task: that is a cancel
  await w.agenda.close(cancel!.id, { reason: 'dismissed' }, { requestId: 'd1', by: 'host' });
  expect(await approvalFor(view, details, ledger)).toEqual({ kind: 'declined' });
});

test('an owner dismissing the cancel task while Create retires it (race) still cancels', async () => {
  const w = world();
  const ledger = w.ledger();
  const { view, broken } = flaky(w.asks);
  await approvalFor(view, details, ledger);
  const [original] = (await w.asks.find({ state: ['open'] })).rows;
  broken.show = true;
  await approvalFor(view, details, ledger);
  broken.show = false;
  const [cancel] = (await w.asks.find({ type: ['task'], state: ['open'] })).rows;
  await w.agenda.answer(original!.id, { effect: 'approve' }, { requestId: 'o1', by: 'host' });
  // the owner's dismissal lands first; Create's own `superseded` close is then a no-op on a closed ask
  await w.agenda.close(cancel!.id, { reason: 'dismissed' }, { requestId: 'd1', by: 'host' });
  expect(await approvalFor(view, details, ledger)).toEqual({ kind: 'declined' });
});

test('a lead ferret’s approve of its sub-ferret’s paid call never approves it', async () => {
  const w = world();
  w.store.leads.set('f1', 'lead');
  await approvalFor(w.asks, details, w.ledger());
  const [row] = (await w.asks.find({ state: ['open'] })).rows;
  await w.store.view('lead').answer(row!.id, { effect: 'approve' }, { requestId: 'l1', by: 'lead' });
  const after = await approvalFor(w.asks, details, w.ledger());
  expect(after.kind).not.toBe('approved');
});

test('durable answers cursor: after a restart only newer answers are read, and each applies once', async () => {
  const w = world();
  await approvalFor(w.asks, details, w.ledger());
  const [row] = (await w.asks.find({ state: ['open'] })).rows;
  await w.agenda.answer(row!.id, { effect: 'approve' }, { requestId: 'o1', by: 'host' });
  expect(await approvalFor(w.asks, details, w.ledger())).toEqual({ kind: 'approved' });
  const cursor = (await w.records()).find(record => record.decision === 'cursor')?.cursor;
  expect(cursor).toBeDefined();
  const seen: Array<string | undefined> = [];
  const spy = new Proxy(w.asks, {
    get: (target, key) =>
      key === 'answers'
        ? (scope: object, after?: string) => (seen.push(after), target.answers(scope, after))
        : Reflect.get(target, key),
  });
  await approvalFor(spy, details, w.ledger());
  expect(seen).toEqual([cursor]);
  expect((await w.records()).filter(record => record.decision === 'approved')).toHaveLength(1);
});

test('a dismissal in the answers feed is not a spend answer: it neither approves nor declines', async () => {
  const w = world();
  await approvalFor(w.asks, details, w.ledger());
  const [row] = (await w.asks.find({ state: ['open'] })).rows;
  await w.agenda.answer(row!.id, { effect: 'dismiss' }, { requestId: 'o9', by: 'host' });
  const after = await approvalFor(w.asks, details, w.ledger());
  expect(after.kind).not.toBe('approved');
  expect((await w.records()).filter(record => record.decision === 'declined' && record.answerId !== undefined)).toEqual(
    [],
  );
});

test('catch-up: an owner answer that landed while Create was not looking is applied once, from the durable cursor', async () => {
  const w = world();
  await approvalFor(w.asks, details, w.ledger());
  const [row] = (await w.asks.find({ state: ['open'] })).rows;
  await w.agenda.answer(row!.id, { effect: 'approve' }, { requestId: 'c1', by: 'host' });
  await catchUpAnswers(w.asks, w.ledger());
  await catchUpAnswers(w.asks, w.ledger()); // a wake-up twice, or a restart: nothing changes
  const records = await w.records();
  expect(records.filter(record => record.decision === 'approved')).toHaveLength(1);
  expect(records.filter(record => record.decision === 'cursor').length).toBeGreaterThan(0);
  expect(await approvalFor(w.asks, details, w.ledger())).toEqual({ kind: 'approved' });
});

test('catch-up: an owner reject declines, and an answer to an ask this ledger never recorded is ignored, never left to stick the cursor', async () => {
  const w = world();
  await approvalFor(w.asks, details, w.ledger());
  const [row] = (await w.asks.find({ state: ['open'] })).rows;
  await w.agenda.answer(row!.id, { effect: 'reject' }, { requestId: 'c2', by: 'host' });
  // a ledger that never recorded this ask (a fresh folder): nothing to apply, so it is recorded as ignored
  const stranger = new SpendLedger(new MemoryStateFolder().port([SPEND_DECISIONS]));
  await catchUpAnswers(w.asks, stranger);
  expect([...(await stranger.decisions()).values()].map(record => record.decision).sort()).toEqual([
    'cursor',
    'ignored',
  ]);
  await catchUpAnswers(w.asks, w.ledger());
  expect((await w.records()).filter(record => record.decision === 'declined')).toHaveLength(1);
});

const second = { ...details, request: 'fedcba9876543210' };
const cursorOf = async (w: ReturnType<typeof world>): Promise<string | undefined> =>
  (await w.records()).filter(record => record.decision === 'cursor').at(-1)?.cursor;

test('L-1: an answer to an ask this ledger has no pending record for is ignored, the cursor moves past it, and a later answer is applied', async () => {
  const w = world();
  // an ask raised by ANOTHER ledger (its journal is gone from this one): this ledger can never apply its answer
  const lost = new SpendLedger(new MemoryStateFolder().port([SPEND_DECISIONS]));
  await approvalFor(w.asks, details, lost);
  const [gone] = (await w.asks.find({ state: ['open'] })).rows;
  await w.agenda.answer(gone!.id, { effect: 'approve' }, { requestId: 'g1', by: 'host' });
  const goneAnswer = (await w.asks.answers({})).rows[0]!;
  await catchUpAnswers(w.asks, w.ledger());
  expect(await cursorOf(w)).toBe(answerCursor(goneAnswer));
  const ignored = (await w.records()).filter(record => record.decision === 'ignored');
  expect(ignored).toMatchObject([{ answerId: goneAnswer.answerId, ask: gone!.id }]);
  // the cursor does not stick: a later answer, to this ledger's own ask, is read from past the ignored one and applied
  await approvalFor(w.asks, second, w.ledger());
  const mine = (await w.asks.find({ state: ['open'] })).rows.find(row => row.id !== gone!.id)!;
  await w.agenda.answer(mine.id, { effect: 'approve' }, { requestId: 'm1', by: 'host' });
  const seen: Array<string | undefined> = [];
  const spy = new Proxy(w.asks, {
    get: (target, key) =>
      key === 'answers'
        ? (scope: object, after?: string) => (seen.push(after), target.answers(scope, after))
        : Reflect.get(target, key),
  });
  await catchUpAnswers(spy, w.ledger());
  expect(seen[0]).toBe(answerCursor(goneAnswer));
  expect((await w.records()).filter(record => record.decision === 'approved')).toHaveLength(1);
  expect(await approvalFor(w.asks, second, w.ledger())).toEqual({ kind: 'approved' });
});

test('L-1: an answer whose pending record is in recovery is ignored by the catch-up, and the cursor moves past it', async () => {
  const w = world();
  const ledger = w.ledger();
  await approvalFor(w.asks, details, ledger);
  const [original] = (await w.asks.find({ state: ['open'] })).rows;
  const offline = new Proxy(w.asks, {
    get: (target, key) =>
      key === 'show'
        ? async () => Promise.reject(new Error('offline'))
        : ((target as never)[key] as () => unknown).bind(target),
  });
  expect((await approvalFor(offline, details, ledger)).kind).toBe('unavailable');
  await w.agenda.answer(original!.id, { effect: 'approve' }, { requestId: 'r1', by: 'host' });
  const answer = (await w.asks.answers({})).rows[0]!;
  await catchUpAnswers(w.asks, ledger);
  expect(await cursorOf(w)).toBe(answerCursor(answer));
  expect((await w.records()).filter(record => record.decision === 'ignored')).toHaveLength(1);
  expect((await w.records()).filter(record => record.decision === 'approved')).toHaveLength(0);
});

test('L-1: a feed that repeats its cursor stops the read, so the money queue never spins', async () => {
  const w = world();
  let reads = 0;
  const stuck = {
    ...w.asks,
    answers: async (_scope: object, after?: string) => {
      reads++;
      if (reads > 50) throw new Error('the read never stopped');
      return {
        v: 1,
        entity: 'answers',
        rows: [],
        next: 'same',
        version: 1,
        indexedAt: '2026-12-09T00:00:00.000Z',
        after,
      };
    },
  } as never;
  await catchUpAnswers(stuck, w.ledger());
  expect(reads).toBeLessThanOrEqual(3);
  expect((await approvalFor(stuck, details, w.ledger())).kind).not.toBe('approved');
  expect(reads).toBeLessThanOrEqual(6);
});

test('L-1: an answer to a raise whose receipt was lost is not ignored: the next dear call owns it and applies it', async () => {
  const w = world();
  // the daemon dies after raise, before the ask is written next to its pending record
  class Dying extends SpendLedger {
    #writes = 0;
    override async remember(decision: Parameters<SpendLedger['remember']>[0]): Promise<void> {
      if (++this.#writes === 2) throw new Error('the daemon died');
      await super.remember(decision);
    }
  }
  const folder = new MemoryStateFolder();
  const first = new SpendLedger(folder.port([SPEND_DECISIONS]));
  const crashing = new Dying(folder.port([SPEND_DECISIONS]));
  expect((await approvalFor(w.asks, details, crashing)).kind).toBe('unavailable');
  const [row] = (await w.asks.find({ state: ['open'] })).rows;
  await w.agenda.answer(row!.id, { effect: 'approve' }, { requestId: 'k1', by: 'host' });
  await catchUpAnswers(w.asks, first);
  const records = [...(await first.decisions()).values()];
  expect(records.filter(record => record.decision === 'ignored')).toEqual([]);
  expect(records.filter(record => record.decision === 'cursor')).toEqual([]);
  expect(await approvalFor(w.asks, details, new SpendLedger(folder.port([SPEND_DECISIONS])))).toEqual({
    kind: 'approved',
  });
});
