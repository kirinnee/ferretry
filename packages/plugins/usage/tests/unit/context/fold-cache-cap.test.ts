import { expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import { err, ok } from '@ferretry/std';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';
import { emptyFold, type FerretFold } from '../../../daemon/lib/context/fold-state.ts';
import { CONTEXT_FOLD_LIMIT, ContextRetention } from '../../../daemon/lib/context/retention.ts';
import { SessionSpendReader } from '../../../daemon/lib/context/session-spend.ts';
import { CATALOG, usage } from '../../support/context-fixtures.ts';

const name = (n: number) => `cache-${String(n).padStart(4, '0')}`;
const world = (initial = 0) => {
  const files = new Map<string, FerretFold>(Array.from({ length: initial }, (_, n) => [name(n), emptyFold()]));
  const live = new Set<string>();
  const missing = new Set<string>();
  const removed: string[] = [];
  const bursts: number[] = [];
  const asked = new Map<string, number>();
  const failed = new Set<string>();
  let removalBurst = 0;
  let listings = 0;
  let peakFiles = initial;
  let spend: SessionSpendReader | undefined;
  let removeGate: (() => Promise<void>) | undefined;
  let eventsGate: (() => Promise<void>) | undefined;
  const yieldToLoop = async () => {
    if (removalBurst > 0) bursts.push(removalBurst);
    removalBurst = 0;
  };
  const retention = new ContextRetention({
    standing: async () => 'present',
    list: async () => {
      listings += 1;
      return [...files.keys()];
    },
    info: async id => ({ live: live.has(id), createdAt: Number(id.slice('cache-'.length)) || 0 }),
    remove: async id => {
      await removeGate?.();
      if (failed.has(id)) throw Error('invented removal refusal');
      files.delete(id);
      removed.push(id);
      removalBurst += 1;
    },
    discard: id => {
      reads.forget(id);
      spend?.forget(id);
    },
    yieldToLoop,
  });
  const write = async (id: string, fold = emptyFold()) =>
    retention.write(id, async () => {
      files.set(id, structuredClone(fold));
      peakFiles = Math.max(peakFiles, files.size);
    });
  const reads = new FoldReads({
    duringRead: async (id, read) => retention.read(id, read),
    store: { read: async id => structuredClone(files.get(id)), write },
    events: async (id, options) => {
      await eventsGate?.();
      asked.set(id, (asked.get(id) ?? 0) + 1);
      if (missing.has(id)) return err({ code: 'not_found', message: 'invented source is gone' });
      return ok({
        v: 1,
        file: `file-${id}`,
        checkpoint: 'same-prefix',
        from: options.from ?? 0,
        end: 100,
        size: 100,
        spendFromOffset: 0,
        events: options.from === 0 ? [usage(1, { messageId: 'original-request' })] : [],
      });
    },
    nowMs: () => 0,
    pageBytes: 100,
    yieldToLoop,
  });
  return {
    files,
    live,
    removed,
    failed,
    bursts,
    asked,
    missing,
    retention,
    reads,
    write,
    counts: () => ({ listings, peakFiles }),
    read: async (id: string) => reads.read(id as FerretId, CATALOG, false, { bytes: 1_000, deadline: 1 }),
    removeGate: (gate?: () => Promise<void>) => {
      removeGate = gate;
    },
    eventsGate: (gate?: () => Promise<void>) => {
      eventsGate = gate;
    },
    finishBurst: () => {
      if (removalBurst > 0) bursts.push(removalBurst);
      removalBurst = 0;
    },
    spender: (ids: readonly string[]) => {
      spend = new SessionSpendReader({
        reads,
        list: async () => ids.map(id => ({ id, state: 'stopped' }) as FerretSummary),
        rates: async () => CATALOG,
        nowMs: () => 0,
        yieldToLoop: async () => {
          await new Promise<void>(resolve => setImmediate(resolve));
        },
      });
      return spend;
    },
  };
};

test('the 2,001st write evicts first; live ferrets survive while ended ones exist, oldest ended first', async () => {
  const w = world();
  w.live.add(name(0));
  for (let n = 0; n <= CONTEXT_FOLD_LIMIT; n += 1) await w.write(name(n));
  expect(w.files.size).toBe(CONTEXT_FOLD_LIMIT);
  expect(w.counts()).toEqual({ listings: 1, peakFiles: CONTEXT_FOLD_LIMIT });
  expect(w.removed).toEqual([name(1)]);
  expect(w.files.has(name(0))).toBe(true);
});

test('boot repairs a home above the cap in removal batches of 32', async () => {
  const w = world(CONTEXT_FOLD_LIMIT + 65);
  await w.retention.sweep();
  w.finishBurst();
  expect(w.files.size).toBe(CONTEXT_FOLD_LIMIT);
  expect(w.removed).toEqual(Array.from({ length: 65 }, (_, n) => name(n)));
  expect(w.bursts).toEqual([32, 32, 1]);
});

test('active readers are pinned, and a read arriving during eviction waits then rebuilds', async () => {
  const w = world(CONTEXT_FOLD_LIMIT);
  const pinned = Promise.withResolvers<void>();
  const reading = w.retention.read(name(0), async () => {
    await pinned.promise;
  });
  await w.write(name(CONTEXT_FOLD_LIMIT));
  expect(w.removed).toEqual([name(1)]);
  pinned.resolve();
  await reading;
  const entered = Promise.withResolvers<void>();
  const removed = Promise.withResolvers<void>();
  w.removeGate(async () => {
    entered.resolve();
    await removed.promise;
  });
  const writing = w.write(name(CONTEXT_FOLD_LIMIT + 1));
  await entered.promise;
  let began = false;
  const waiting = w.retention.read(name(0), async () => {
    began = true;
  });
  await Promise.resolve();
  expect(began).toBe(false);
  removed.resolve();
  await Promise.all([writing, waiting]);
  expect(began).toBe(true);
  expect(w.removed).toEqual([name(1), name(0)]);
});

test('a removal failure skips the new write, and concurrent admissions never pass the cap', async () => {
  const w = world(CONTEXT_FOLD_LIMIT);
  w.failed.add(name(0));
  await w.write('new');
  expect(w.files.has('new')).toBe(false);
  expect(w.files.size).toBe(CONTEXT_FOLD_LIMIT);
  w.failed.clear();
  await Promise.all([w.write(name(CONTEXT_FOLD_LIMIT)), w.write(name(CONTEXT_FOLD_LIMIT + 1))]);
  expect(w.files.size).toBe(CONTEXT_FOLD_LIMIT);
  expect(w.counts().peakFiles).toBe(CONTEXT_FOLD_LIMIT);
});

test('an evicted fold is rebuilt with the same numbers; an absent transcript is unreadable with its reason', async () => {
  const w = world();
  const before = await w.read(name(0));
  for (let n = 1; n <= CONTEXT_FOLD_LIMIT; n += 1) await w.write(name(n));
  expect(w.files.has(name(0))).toBe(false);
  const after = await w.read(name(0));
  expect(after.status).toBe('read');
  expect(after.fold.totals).toEqual(before.fold.totals);
  expect(w.asked.get(name(0))).toBe(2);
  await w.write(name(CONTEXT_FOLD_LIMIT + 1));
  w.missing.add(name(0));
  const unavailable = await w.read(name(0));
  expect(unavailable.status).toBe('unreadable');
  expect(unavailable.note).toContain('no transcript');
  const spend = w.spender([name(0)]);
  let figures = spend.spend([name(0)]).get(name(0));
  for (let n = 0; n < 20 && figures?.status !== 'unreadable'; n += 1) {
    await new Promise<void>(resolve => setImmediate(resolve));
    figures = spend.spend([name(0)]).get(name(0));
  }
  expect(figures?.status).toBe('unreadable');
  expect(figures).not.toHaveProperty('cost');
  expect(figures).not.toHaveProperty('inputTokens');
});

test('one sessionSpend batch of 340 ferrets fits without eviction or repeated folding', async () => {
  const w = world();
  const ids = Array.from({ length: 340 }, (_, n) => name(n));
  const spend = w.spender(ids);
  expect(spend.spend(ids).size).toBe(340);
  let result = spend.spend(ids);
  for (let n = 0; n < 5_000 && [...result.values()].some(v => v.status !== 'read'); n += 1) {
    await new Promise<void>(resolve => setImmediate(resolve));
    result = spend.spend(ids);
  }
  expect([...result.values()].every(v => v.status === 'read')).toBe(true);
  expect(w.files.size).toBe(340);
  expect(w.removed).toEqual([]);
  expect([...w.asked.values()]).toEqual(Array.from({ length: 340 }, () => 1));
});

test('forgetting while sessionSpend awaits a fold cannot restore its old cache entry', async () => {
  const w = world();
  const entered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  w.eventsGate(async () => {
    entered.resolve();
    await released.promise;
  });
  const spend = w.spender([name(0)]);
  spend.spend([name(0)]);
  await entered.promise;
  spend.forget(name(0));
  released.resolve();
  for (let n = 0; n < 5; n += 1) await new Promise<void>(resolve => setImmediate(resolve));
  expect(spend.spend([name(0)]).get(name(0))?.status).toBe('pending');
  w.eventsGate();
  // Finish the newly demanded read so the test leaves no background worker behind.
  for (let n = 0; n < 20; n += 1) await new Promise<void>(resolve => setImmediate(resolve));
});
