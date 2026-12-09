import { expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { SPEND_DECISIONS } from '../../contract/index.ts';
import { approvalFor, SpendLedger } from '../../daemon/lib/spend.ts';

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
