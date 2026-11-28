import { expect, test } from 'bun:test';
import type { AskRef, AsksApi, EntryId, SourceKey } from '@ferretry/core-asks/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { asksPort } from '../../../../core/asks/daemon/adapters/asks-port.ts';
import { agendaService, FakeLedgerRepository } from '../../../../core/asks/tests/unit/daemon/routes/support.ts';
import { CreateConfigSchema, SPEND_LEDGER, SPEND_DECISIONS } from '../../contract/index.ts';
import manifest from '../../manifest.ts';
import { paidCall, serialQueue } from '../../daemon/lib/paid-call.ts';
import { approvalFor, SpendLedger } from '../../daemon/lib/spend.ts';

const details = {
  tool: 'generate_image' as const,
  what: 'one picture',
  promptLabel: 'Prompt',
  ferret: 's1',
  request: 'abcdef0123456789',
  earlierSpends: 0,
  cost: 1_200_000,
  model: 'flux-pro',
  threshold: 1_000_000,
  prompt: 'a fox',
};
function world() {
  const repository = new FakeLedgerRepository();
  const service = agendaService(repository);
  const api = () =>
    asksPort(
      service,
      { ferrets: async () => ['s1'] },
      () =>
        ({
          schema: { parse: (ref: unknown) => ref },
        }) as never,
    );
  const asks = api();
  const folder = new MemoryStateFolder();
  const ledger = () => new SpendLedger(folder.port(manifest.data.state));
  let submissions = 0;
  const serial = serialQueue();
  const call = (port: Pick<AsksApi, 'raise' | 'get' | 'answers'> = asks) =>
    serial(() =>
      paidCall(
        {
          asks: port,
          ledger: ledger(),
          now: () => new Date('2026-11-28T00:00:00.000Z'),
          config: () => ({ ...CreateConfigSchema.parse({}), timeZone: 'UTC' }),
        },
        {
          ...details,
          label: 'picture',
          priced: 'table',
          provider: 'test provider',
          cheaper: 'Use a cheaper model',
          run: async () => {
            submissions += 1;
            return { made: true };
          },
        },
      ),
    );
  const open = () => asks.open({ source: 'create-spend' as SourceKey });
  const answer = (ref: AskRef, decision: 'approve' | 'reject') =>
    service.answer(ref.ferret, ref.id, { kind: 'permission', decision }, { kind: 'human' });
  const archive = async () => {
    for (let i = 0; i < 100; i++) {
      const ref = await asks.raise({
        source: 'daemon' as SourceKey,
        entry: `later-${i}` as EntryId,
        ref: {},
        kind: 'permission',
        subject: 'Later ask',
        why: 'Synthetic archival test',
        ferret: 's1',
        raisedBy: { kind: 'daemon' },
      });
      await asks.close(ref, 'expired');
    }
  };
  const lines = () => (folder.files.get(SPEND_LEDGER.path) ?? '').trim().split('\n').filter(Boolean);
  return { asks, api, service, folder, ledger, call, open, answer, archive, submissions: () => submissions, lines };
}

test('100 real later closes archive an expired ask; late approval fails; same request gets one durable successor', async () => {
  const w = world();
  await w.call();
  const [first] = await w.open();
  const ref = { ferret: 's1', id: first!.id };
  await w.asks.close(ref, 'expired');
  await w.archive();
  expect(await w.asks.get(ref)).toBeUndefined();
  const late = await w.answer(ref, 'approve');
  expect(late.ok).toBe(false);
  if (!late.ok) expect(late.error.code).toBe('not-found');
  const retry = await w.call();
  expect(retry.ok).toBe(false);
  expect(await w.open()).toHaveLength(1);
  const [successor] = await w.open();
  expect(successor!.id).not.toBe(first!.id);
  for (let i = 0; i < 3; i++) await w.call(w.api());
  expect((await w.open()).map(ask => ask.id)).toEqual([successor!.id]);
  expect(w.submissions()).toBe(0);
  expect(w.lines()).toHaveLength(0);
  await w.answer({ ferret: 's1', id: successor!.id }, 'approve');
  await Promise.all([w.call(), w.call(), w.call()]);
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

test('an approved unused decision read before archival survives Create restart and spends once', async () => {
  const w = world();
  await w.call();
  const [first] = await w.open();
  const ref = { ferret: 's1', id: first!.id };
  await w.answer(ref, 'approve');
  expect(await approvalFor(w.asks, details, w.ledger())).toEqual({ kind: 'approved' });
  await w.archive();
  expect(await w.asks.get(ref)).toBeUndefined();
  expect(await w.asks.answers({ source: 'create-spend' as SourceKey })).toHaveLength(0);
  await Promise.all([w.call(w.api()), w.call(w.api()), w.call(w.api())]);
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

test.each(['reject', 'dismiss'] as const)(
  'an observed owner %s remains closed after archive and restart',
  async effect => {
    const w = world();
    await w.call();
    const [first] = await w.open();
    const ref = { ferret: 's1', id: first!.id };
    if (effect === 'reject') await w.answer(ref, 'reject');
    else await w.service.dismiss(ref.ferret, ref.id, { kind: 'human' });
    expect((await w.call()).ok).toBe(false);
    await w.archive();
    await w.call(w.api());
    await w.call(w.api());
    expect(await w.open()).toHaveLength(0);
    expect(w.submissions()).toBe(0);
    expect(w.lines()).toHaveLength(0);
  },
);

test('a failed board read spends nothing and repeated retries keep the same fresh ask, whose approval works', async () => {
  const w = world();
  await w.call();
  const broken = { raise: w.asks.raise, answers: async () => [], get: async () => undefined };
  const failed = await w.call(broken);
  expect(failed.ok).toBe(false);
  if (!failed.ok) {
    expect(failed.answer.text).toContain('fresh ask');
    expect(failed.answer.text).not.toContain('archived');
  }
  const opened = await w.open();
  expect(opened).toHaveLength(2);
  const successor = opened.at(-1)!;
  for (let i = 0; i < 3; i++) await w.call(broken);
  expect((await w.open()).map(ask => ask.id)).toEqual(opened.map(ask => ask.id));
  expect(w.submissions()).toBe(0);
  expect(w.lines()).toHaveLength(0);
  await w.answer({ ferret: 's1', id: successor.id }, 'approve');
  await w.call();
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

test('a late answer to the predecessor cannot spend after renewal; only the successor approval can', async () => {
  const w = world();
  await w.call();
  const [first] = await w.open();
  await w.call({ raise: w.asks.raise, answers: async () => [], get: async () => undefined });
  const successor = (await w.open()).at(-1)!;
  await w.answer({ ferret: 's1', id: first!.id }, 'approve');
  await w.call();
  expect(w.submissions()).toBe(0);
  expect(w.lines()).toHaveLength(0);
  expect((await w.open()).map(ask => ask.id)).toEqual([successor.id]);
  await w.answer({ ferret: 's1', id: successor.id }, 'approve');
  await w.call();
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

test('a thrown board read is retried; a failed receipt read or write never permits spending', async () => {
  const w = world();
  await w.call();
  const [first] = await w.open();
  const broken = {
    raise: w.asks.raise,
    answers: async () => {
      throw new Error('temporary read failure');
    },
    get: w.asks.get,
  };
  expect((await w.call(broken)).ok).toBe(false);
  expect(await w.open()).toHaveLength(1);
  expect(w.submissions()).toBe(0);
  await w.answer({ ferret: 's1', id: first!.id }, 'approve');
  const state = w.folder.port(manifest.data.state);
  const ledger = new SpendLedger({
    ...state,
    append: async () => {
      throw new Error('disk full');
    },
  });
  expect((await approvalFor(w.asks, details, ledger)).kind).toBe('unavailable');
  expect(w.submissions()).toBe(0);
  w.folder.plant(SPEND_DECISIONS, 'damaged-line\n');
  expect((await w.call()).ok).toBe(false);
  expect(w.submissions()).toBe(0);
  w.folder.plant(SPEND_DECISIONS, '');
  await w.call();
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

test('reading a cheaper unused approval while a higher price asks also preserves it through archival', async () => {
  const w = world();
  await w.call();
  const [first] = await w.open();
  await w.answer({ ferret: 's1', id: first!.id }, 'approve');
  expect((await approvalFor(w.asks, { ...details, cost: 1_300_000 }, w.ledger())).kind).toBe('waiting');
  await w.archive();
  await w.call();
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

test('an answered item whose receipt read failed does not become a terminal refusal', async () => {
  const w = world();
  await w.call();
  const [first] = await w.open();
  await w.answer({ ferret: 's1', id: first!.id }, 'approve');
  expect((await w.call({ raise: w.asks.raise, get: w.asks.get, answers: async () => [] })).ok).toBe(false);
  expect(w.submissions()).toBe(0);
  expect(w.folder.files.get(SPEND_DECISIONS.path) ?? '').toBe('');
  await w.call();
  expect(w.submissions()).toBe(1);
  expect(w.lines()).toHaveLength(1);
});

test.each(['approve', 'reject'] as const)(
  'known gap: an owner %s archived before Create reads it asks afresh, never spends the lost decision',
  async decision => {
    const w = world();
    await w.call();
    const [first] = await w.open();
    const ref = { ferret: 's1', id: first!.id };
    await w.answer(ref, decision);
    // Deliberately do NOT retry Create while the answer is still visible.
    await w.archive();
    expect(await w.asks.get(ref)).toBeUndefined();
    expect(await w.asks.answers({ source: 'create-spend' as SourceKey })).toHaveLength(0);
    await w.call(w.api());
    const [successor] = await w.open();
    expect(successor!.id).not.toBe(first!.id);
    await w.call(w.api());
    await w.call(w.api());
    expect((await w.open()).map(ask => ask.id)).toEqual([successor!.id]);
    expect(w.submissions()).toBe(0);
    expect(w.lines()).toHaveLength(0);
    await w.answer({ ferret: 's1', id: successor!.id }, 'approve');
    await Promise.all([w.call(w.api()), w.call(w.api()), w.call(w.api())]);
    expect(w.submissions()).toBe(1);
    expect(w.lines()).toHaveLength(1);
  },
);
