import { expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { CreateConfigSchema, SPEND_DECISIONS, SPEND_LEDGER } from '../../contract/index.ts';
import { paidCall, type PaidJob } from '../../daemon/lib/paid-call.ts';
import { requestStem } from '../../daemon/lib/spend-holds.ts';
import { approvalFor, SpendLedger } from '../../daemon/lib/spend.ts';

const config = { ...CreateConfigSchema.parse({}), timeZone: 'UTC' };
const request = 'abcdef0123456789';
const job = (ran: { n: number }, cost = 1_200_000): PaidJob<{ ok: true }> => ({
  tool: 'generate_image',
  model: 'flux-pro',
  label: 'flux-pro',
  ferret: 'f1',
  request,
  cost: cost as never,
  priced: 'fal' as never,
  provider: 'fal',
  what: 'one picture',
  promptLabel: 'Prompt',
  prompt: 'a fox',
  cheaper: 'Try a cheaper model',
  run: async () => {
    ran.n++;
    return { ok: true as const };
  },
});
const details = {
  tool: 'generate_image' as const,
  what: 'one picture',
  promptLabel: 'Prompt',
  ferret: 'f1',
  request,
  receiptSequence: 0,
  cost: 1_200_000,
  model: 'flux-pro',
  threshold: 1_000_000,
  prompt: 'a fox',
};

function world() {
  const store = new StubAsksV2Store();
  const asks = store.view('create');
  const agenda = store.view('agenda');
  const folder = new MemoryStateFolder();
  const ledger = new SpendLedger(folder.port([SPEND_LEDGER, SPEND_DECISIONS]));
  const journal = async () => (await folder.port([SPEND_DECISIONS]).records(SPEND_DECISIONS)).records;
  const deps = { config: () => config, ledger, asks, now: () => new Date('2026-12-09T00:00:00Z') };
  const open = async () => (await asks.find({ state: ['open'] })).rows;
  return { store, asks, agenda, deps, ledger, open, journal };
}

const text = (answer: { ok: boolean; answer?: unknown }): string => JSON.stringify(answer);

test('a dismissed ask is closed words, a closed one renews, a rejected request asks again: nothing is spent', async () => {
  const w = world();
  const ran = { n: 0 };
  await paidCall(w.deps, job(ran));
  const [first] = await w.open();
  await w.agenda.close(first!.id, { reason: 'dismissed' }, { requestId: 'd1', by: 'host' });
  expect(text(await paidCall(w.deps, job(ran)))).toContain('was dismissed without an answer');

  const e = world();
  await paidCall(e.deps, job(ran));
  const [ask] = await e.open();
  await e.asks.close(ask!.id, { reason: 'expired' }, { requestId: 'x1' });
  expect(text(await paidCall(e.deps, job(ran)))).toContain('A fresh ask');

  const r = world();
  await paidCall(r.deps, job(ran));
  const [asked] = await r.open();
  await r.agenda.answer(asked!.id, { effect: 'reject' }, { requestId: 'rj1', by: 'host' });
  expect(text(await paidCall(r.deps, job(ran)))).toContain('declined');
  // the rejected request is held: even a cheap call of it asks again
  expect(text(await paidCall(r.deps, job(ran, 10_000)))).toContain('rejected this same request earlier');
  expect(ran.n).toBe(0);
});

test('an approval that cannot be read right after the raise is a recovery, and a lost recovery receipt is found by its key', async () => {
  const w = world();
  const show = { broken: true };
  const view = new Proxy(w.asks, {
    get: (target, key) =>
      key === 'show' && show.broken
        ? async () => Promise.reject(new Error('offline'))
        : ((target as never)[key] as () => unknown).bind(target),
  });
  expect((await approvalFor(view, details, w.ledger)).kind).toBe('unavailable');
  expect((await w.asks.find({ type: ['task'], state: ['open'] })).rows).toHaveLength(1);
  // the journal lost the recovery receipt: the key names the same task, never a second
  const [record] = (await w.journal()).filter(each => each.recovery?.ask !== undefined);
  await w.ledger.remember({ ...record!, recovery: {} });
  expect((await approvalFor(view, details, w.ledger)).kind).toBe('unavailable');
  expect((await w.asks.find({ type: ['task'], state: ['open'] })).rows).toHaveLength(1);
  expect((await w.journal()).find(each => each.recovery?.ask !== undefined)?.recovery?.ask).toBe(record!.recovery!.ask);
  show.broken = false;
});

/** An asks view whose named methods can be made to fail or to run a step first. */
const rigged = (asks: ReturnType<typeof world>['asks']) => {
  const rig: { show: boolean; answers: boolean; beforeClose?: () => Promise<void> } = { show: false, answers: false };
  const view = new Proxy(asks, {
    get: (target, key) => {
      if (key === 'show' && rig.show) return async () => Promise.reject(new Error('offline'));
      if (key === 'answers' && rig.answers) return async () => Promise.reject(new Error('feed offline'));
      if (key === 'close' && rig.beforeClose !== undefined)
        return async (...args: unknown[]) => {
          await rig.beforeClose?.();
          return await (target.close as (...a: unknown[]) => Promise<void>)(...args);
        };
      return ((target as never)[key] as () => unknown).bind(target);
    },
  });
  return { view, rig };
};

/** A stuck decision: the original ask is open and the owner has a standing cancel task. */
async function stuck() {
  const w = world();
  const { view, rig } = rigged(w.asks);
  await approvalFor(view, details, w.ledger);
  const [original] = (await w.asks.find({ state: ['open'] })).rows;
  rig.show = true;
  await approvalFor(view, details, w.ledger);
  rig.show = false;
  const [cancel] = (await w.asks.find({ type: ['task'], state: ['open'] })).rows;
  return { w, view, rig, original: original!, cancel: cancel! };
}

test('a matching approval retires the cancel task (closed as superseded) and then approves, once', async () => {
  const { w, view, original, cancel } = await stuck();
  await w.agenda.answer(original.id, { effect: 'approve' }, { requestId: 'o1', by: 'host' });
  expect(await approvalFor(view, details, w.ledger)).toEqual({ kind: 'approved' });
  expect((await w.asks.show(cancel.id))?.closeReason).toBe('superseded');
  expect(await approvalFor(view, details, w.ledger)).toEqual({ kind: 'approved' });
});

test('a cancel task Create already retired is cleared when it is found again', async () => {
  const { w, view, cancel } = await stuck();
  await w.asks.close(cancel.id, { reason: 'superseded' }, { requestId: 'sup1' });
  expect((await approvalFor(view, details, w.ledger)).kind).toBe('waiting');
});

test('an owner dismissing the cancel task while Create is retiring it still cancels the call', async () => {
  const { w, view, rig, original, cancel } = await stuck();
  await w.agenda.answer(original.id, { effect: 'approve' }, { requestId: 'o1', by: 'host' });
  rig.beforeClose = async () => {
    rig.beforeClose = undefined;
    await w.agenda.close(cancel.id, { reason: 'dismissed' }, { requestId: 'd1', by: 'host' });
  };
  expect(await approvalFor(view, details, w.ledger)).toEqual({ kind: 'declined' });
});

test('an approval read while the cancel task cannot be retired shows the recovery again', async () => {
  const { w, view, rig, original } = await stuck();
  await w.agenda.answer(original.id, { effect: 'approve' }, { requestId: 'o1', by: 'host' });
  rig.show = true;
  expect((await approvalFor(view, details, w.ledger)).kind).toBe('unavailable');
});

test('answers that cannot be read leave a pending decision on its recovery, and nothing is spent', async () => {
  const w = world();
  const { view, rig } = rigged(w.asks);
  await approvalFor(view, details, w.ledger);
  rig.answers = true;
  expect((await approvalFor(view, details, w.ledger)).kind).toBe('unavailable');
});

test('a pending decision whose ask is gone is a hold; one whose ask closed or is open is left alone', async () => {
  const entry = `${requestStem('f1', request)}0-1200000`;
  const gone = world();
  await gone.ledger.remember({ ferret: 'f1', entry, attempt: 0, decision: 'pending', ask: 'A99999' as never });
  expect(await approvalFor(gone.asks, details, gone.ledger)).toMatchObject({ kind: 'closed', why: 'gone' });

  const open = world();
  await approvalFor(open.asks, details, open.ledger);
  const [ask] = await open.open();
  await open.ledger.remember({ ferret: 'f1', entry, attempt: 0, decision: 'pending', ask: ask!.id });
  expect((await approvalFor(open.asks, details, open.ledger)).kind).toBe('waiting');

  const closed = world();
  await approvalFor(closed.asks, details, closed.ledger);
  const [dismissed] = await closed.open();
  await closed.agenda.close(dismissed!.id, { reason: 'dismissed' }, { requestId: 'dd', by: 'host' });
  await closed.ledger.remember({ ferret: 'f1', entry, attempt: 0, decision: 'pending', ask: dismissed!.id });
  expect((await approvalFor(closed.asks, details, closed.ledger)).kind).not.toBe('approved');
});

test('a pending decision that lost its raise receipt is bound to the ask its key made, never a second', async () => {
  const w = world();
  const entry = `${requestStem('f1', request)}0-1200000`;
  await w.ledger.remember({ ferret: 'f1', entry, attempt: 0, decision: 'pending' });
  expect((await approvalFor(w.asks, details, w.ledger)).kind).toBe('waiting');
  expect(await w.open()).toHaveLength(1);
});

test('the same call again while its question is open is that ferret asking anew, and a failure there stops nothing', async () => {
  const { w, view } = await stuck();
  const again: string[] = [];
  const asks = Object.assign(Object.create(view), {
    askedAgain: async (ask: string) => {
      again.push(ask);
      throw new Error('the store is busy');
    },
  }) as typeof view;
  const other = { ...details, request: `${details.request}-other` };
  const first = await approvalFor(asks, other, w.ledger);
  expect(first).toMatchObject({ kind: 'waiting' });
  expect(await approvalFor(asks, other, w.ledger)).toEqual(first);
  expect(again).toEqual([(first as { ask: string }).ask, (first as { ask: string }).ask]);
});
