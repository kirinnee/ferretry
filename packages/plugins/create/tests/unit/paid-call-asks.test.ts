import { expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { CreateConfigSchema, SPEND_DECISIONS, SPEND_LEDGER } from '../../contract/index.ts';
import { paidCall, type PaidJob } from '../../daemon/lib/paid-call.ts';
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
