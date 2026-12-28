import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import { err, ok } from '@ferretry/std';
import type { SessionSpend } from '../../../contract/index.ts';
import { ContextAnalyzer } from '../../../daemon/lib/context/analyzer.ts';
import { FoldReads, type FoldStore, generationKey } from '../../../daemon/lib/context/fold-reads.ts';
import { emptyFold, type FerretFold } from '../../../daemon/lib/context/fold-state.ts';
import { SessionSpendReader, SPEND_LIMITS } from '../../../daemon/lib/context/session-spend.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { call, CATALOG, compaction, message, T0, usage } from '../../support/context-fixtures.ts';

const MiB = 1024 * 1024;
const id = (name: string): FerretId => name as FerretId;
const summary = (name: string, state: FerretSummary['state'] = 'working'): FerretSummary =>
  ({
    id: id(name),
    name,
    harness: 'claude-code',
    state,
    createdAt: new Date(T0).toISOString(),
  }) as unknown as FerretSummary;

/** A transcript of `size` bytes: each 4 MiB page holds one turn (a message and a model request), whatever its width. */
const pageEvents = (page: number): ContextEvent[] => [
  message(page * 10, 'user', 10),
  usage(page * 10 + 1, { messageId: `m-${String(page)}` }),
];

class World {
  now = T0;
  /** Bytes of each transcript; a missing one is "not found". */
  sizes = new Map<string, number>();
  refused = new Map<string, string>();
  states = new Map<string, FerretSummary['state']>();
  /** What happened, in order: `read:<ferret>:<from>` and `yield`. */
  log: string[] = [];
  stored = new Map<string, FerretFold>();
  listFails = false;
  ratesFail = false;
  stalled = false;

  readonly store: FoldStore = {
    read: async ferret => this.stored.get(ferret),
    write: async (ferret, fold) => void this.stored.set(ferret, JSON.parse(JSON.stringify(fold)) as FerretFold),
  };

  readonly reads = new FoldReads({
    events: async (ferret, options) => {
      this.log.push(`${options.validateOnly ? 'probe' : 'read'}:${ferret}:${String(options.from)}`);
      const refusal = this.refused.get(ferret);
      if (refusal !== undefined) return err({ code: refusal, message: refusal });
      const size = this.sizes.get(ferret);
      if (size === undefined) return err({ code: 'not_found', message: 'none' });
      const from = options.from ?? 0;
      const end = this.stalled || options.validateOnly ? from : Math.min(size, from + (options.maxBytes ?? 0));
      const page = Math.floor(from / (4 * MiB));
      return ok({
        v: 1,
        spendFromOffset: 0,
        file: `f-${ferret}`,
        from,
        end,
        size,
        events: end > from ? pageEvents(page) : [],
      });
    },
    store: this.store,
    nowMs: () => this.now,
    yieldToLoop: async () => {
      this.log.push('yield');
      await new Promise(resolve => setImmediate(resolve));
    },
    pageBytes: 4 * MiB,
  });

  readonly reader = new SessionSpendReader({
    reads: this.reads,
    list: async () => {
      if (this.listFails) throw new Error('no list');
      return [...this.sizes.keys()].map(name => summary(name, this.states.get(name) ?? 'working'));
    },
    rates: async () => {
      if (this.ratesFail) throw new Error('no rates');
      return CATALOG;
    },
    nowMs: () => this.now,
    yieldToLoop: async () => {
      this.log.push('yield');
      await new Promise(resolve => setImmediate(resolve));
    },
  });

  /**
   * Waits until the reader is idle. The reader gives way once per session it reads, and a hop on a timer costs a whole
   * millisecond whatever the machine does (4.5 s of hops for 2,001 sessions on a loaded one, past Bun's 5 s limit for a test), so
   * the hops here are `setImmediate`. It never gives up quietly: a reader still busy after far more rounds than any read needs
   * is stuck, and says so.
   */
  async settle(): Promise<void> {
    const ceiling = 50_000;
    let rounds = 0;
    while (this.reader.busy) {
      if (rounds >= ceiling)
        throw new Error(
          `the background reader was still busy after ${String(rounds)} rounds (${String(this.log.filter(line => line.startsWith('read:')).length)} reads, ${String(this.log.filter(line => line === 'yield').length)} yields): it is stuck, not slow`,
        );
      await new Promise(resolve => setImmediate(resolve));
      rounds += 1;
    }
  }
  spendOf(session: string): SessionSpend {
    return this.reader.spend([session]).get(session) as SessionSpend;
  }
}

describe('session spend, answered from memory', () => {
  test('a zero-progress transcript lets the worker go idle; only later demand after backoff retries', async () => {
    // Arrange: a permanently incomplete record, with a different readable ferret behind it.
    const w = new World();
    w.sizes.set('stuck', MiB);
    w.stalled = true;
    w.reader.spend(['stuck']);

    // Act: viewers leave. There is no timer or partial requeue to keep the worker alive.
    await w.settle();

    // Assert: one read, idle worker, and no reads from repeated demands during backoff.
    expect(w.reader.busy).toBe(false);
    expect(w.spendOf('stuck')).toMatchObject({ status: 'partial', note: expect.stringContaining('paused') });
    expect(w.log.filter(line => line.startsWith('read:'))).toHaveLength(1);
    w.now += SPEND_LIMITS.retryMs - 1;
    w.reader.spend(['stuck']);
    expect(w.reader.busy).toBe(false);
    w.now += 1;
    w.reader.spend(['stuck']);
    await w.settle();
    expect(w.log.filter(line => line.startsWith('read:'))).toHaveLength(2);
    expect(w.reader.busy).toBe(false);
    w.stalled = false;
    w.now += SPEND_LIMITS.retryMs;
    w.reader.spend(['stuck']);
    await w.settle();
    expect(w.spendOf('stuck')).toMatchObject({ status: 'read', calls: 1 });
  });
  test('60 sessions at once come back in one answer, one entry each, with no transcript read inside the call', () => {
    const w = new World();
    const sessions = Array.from({ length: 60 }, (_, n) => `s${String(n)}`);
    for (const session of sessions) w.sizes.set(session, 200 * MiB);
    const answer = w.reader.spend(sessions);

    expect(answer.size).toBe(60);
    expect([...answer.values()].every(entry => entry.status === 'pending' && entry.note.length > 0)).toBe(true);
    // Answered by the call itself, not by a promise it waits on.
    expect(answer).toBeInstanceOf(Map);
    // Nothing was read by the call itself; the reader gives way first.
    expect(w.log.filter(line => line.startsWith('read:'))).toEqual([]);
    expect(w.reader.busy).toBe(true);
  });

  test('asking for the same session twice in one call answers it once', () => {
    const w = new World();
    expect(w.reader.spend(['a', 'a', 'a']).size).toBe(1);
  });

  test('fills in the figures behind the call, so the next call has them: counts, gross input, cache, output, cost', async () => {
    const w = new World();
    w.sizes.set('a', 4 * MiB);
    expect(w.spendOf('a').status).toBe('pending');
    await w.settle();
    const spend = w.spendOf('a');
    expect(spend).toMatchObject({
      status: 'read',
      turns: 1,
      calls: 1,
      // usage(): 100 uncached + 9 000 cache read, no write: gross 9 100, cached 9 000, out 200
      inputTokens: 9_100,
      cachedInputTokens: 9_000,
      cacheWriteInputTokens: 0,
      outputTokens: 200,
    });
    expect((spend as { cost: unknown }).cost).toMatchObject({ unpricedCalls: expect.any(Number) });
  });

  test('keeps the cost cells of what it read, so a rolling sum is answered from memory too', async () => {
    const w = new World();
    w.sizes.set('a', 4 * MiB);
    w.reader.spend(['a']);
    expect(w.reader.windowsOf('a')).toBeUndefined();
    await w.settle();
    const cells = w.reader.windowsOf('a');
    expect(cells?.evictedThrough).toBeUndefined();
    expect(Object.values(cells?.windows ?? {}).reduce((calls, cell) => calls + cell.calls, 0)).toBe(1);
    expect(w.reader.windowsOf('never-asked')).toBeUndefined();
  });

  test('says when the read its cells come from began, so a reader of them can tell a read from before the last change', async () => {
    const w = new World();
    w.sizes.set('a', 4 * MiB);
    w.reader.spend(['a']);
    expect(w.reader.readAtOf('a')).toBeUndefined();
    w.now = T0 + 5_000;
    await w.settle();
    expect(w.reader.readAtOf('a')).toBe(T0 + 5_000);
    expect(w.reader.readAtOf('never-asked')).toBeUndefined();
  });

  test('says whether a read went to the END of the transcript: not before any read, not while it is paused, yes once it is whole', async () => {
    const w = new World();
    w.sizes.set('done', MiB);
    w.sizes.set('stuck', MiB);
    expect(w.reader.reachedEndOf('done')).toBe(false);
    w.stalled = true;
    w.reader.spend(['stuck']);
    await w.settle();
    expect(w.reader.reachedEndOf('stuck')).toBe(false);
    w.stalled = false;
    w.reader.spend(['done']);
    await w.settle();
    expect(w.spendOf('done')).toMatchObject({ status: 'read' });
    expect(w.reader.reachedEndOf('done')).toBe(true);
    expect(w.reader.reachedEndOf('nobody')).toBe(false);
  });
  test('is the very number the Context view shows for the ferret', async () => {
    const w = new World();
    w.sizes.set('a', 12 * MiB);
    w.reader.spend(['a']);
    await w.settle();
    const analyzer = new ContextAnalyzer(
      {
        events: async () => err({ code: 'not_found', message: 'unused' }),
        store: w.store,
        nowMs: () => w.now,
        yieldToLoop: async () => undefined,
        get: async ferret => summary(ferret),
        list: async () => [],
        rates: async () => CATALOG,
      },
      w.reads,
    );
    const view = await analyzer.analyze(id('a'), 'self', { fresh: false, mayRead: () => true });
    const spend = w.spendOf('a') as Extract<SessionSpend, { turns: number }>;
    expect(spend.cost).toEqual(view.kpis.cost);
    expect([spend.turns, spend.calls, spend.inputTokens, spend.outputTokens]).toEqual([
      view.kpis.turns,
      view.kpis.calls,
      view.kpis.tokensIn,
      view.kpis.tokensOut,
    ]);
  });

  test('reads a 200 MB transcript a bite at a time, giving way between pages, and says how far it has got', async () => {
    const w = new World();
    w.sizes.set('big', 200 * MiB);
    w.reader.spend(['big']);
    await w.settle();

    // Every page read was followed by a yield before the next one: the loop is never held by a run of reads.
    const reads = w.log.filter(line => line.startsWith('read:'));
    expect(reads.length).toBe(50);
    for (let at = 0; at < w.log.length - 1; at += 1)
      expect(w.log[at]?.startsWith('read:') && w.log[at + 1]?.startsWith('read:')).toBe(false);
    const done = w.spendOf('big');
    expect(done).toMatchObject({ status: 'read', turns: 50, calls: 50 });
  });

  test('shows a half-read transcript as partial with its progress while the rest is still being read', async () => {
    const w = new World();
    w.sizes.set('big', 200 * MiB);
    w.reader.spend(['big']);
    // The first bite is 32 MiB (8 pages): let the reader get that far and look in between.
    let seen: SessionSpend | undefined;
    for (let rounds = 0; rounds < 4_000 && seen === undefined; rounds += 1) {
      await new Promise(resolve => setTimeout(resolve, 0));
      const now = w.reader.spend(['big']).get('big') as SessionSpend;
      if (now.status === 'partial') seen = now;
    }
    expect(seen).toMatchObject({ status: 'partial' });
    expect((seen as { note: string }).note).toMatch(/^Read \d+% of its transcript so far/);
    expect((seen as { calls: number }).calls).toBeGreaterThan(0);
    await w.settle();
  });

  test('picks up a transcript that grew, once the recheck time has passed, and shows the old figure meanwhile', async () => {
    const w = new World();
    w.sizes.set('a', 4 * MiB);
    w.reader.spend(['a']);
    await w.settle();
    expect(w.spendOf('a')).toMatchObject({ calls: 1 });

    w.sizes.set('a', 8 * MiB);
    w.log.length = 0;
    // Too soon: nothing is queued, the old figure stands.
    expect(w.spendOf('a')).toMatchObject({ calls: 1 });
    expect(w.reader.busy).toBe(false);

    w.now += SPEND_LIMITS.recheckRunningMs;
    expect(w.spendOf('a')).toMatchObject({ calls: 1 });
    expect(w.reader.busy).toBe(true);
    await w.settle();
    expect(w.spendOf('a')).toMatchObject({ status: 'read', calls: 2 });
    expect(w.log.filter(line => line.startsWith('read:'))[0]).toBe('read:a:4194304');
  });

  test('looks at a stopped ferret less often than a running one', async () => {
    const w = new World();
    w.states.set('done', 'stopped');
    w.sizes.set('done', MiB);
    w.reader.spend(['done']);
    await w.settle();
    w.now += SPEND_LIMITS.recheckRunningMs;
    w.reader.spend(['done']);
    expect(w.reader.busy).toBe(false);
    w.now += SPEND_LIMITS.recheckStoppedMs;
    w.reader.spend(['done']);
    expect(w.reader.busy).toBe(true);
    await w.settle();
  });

  test('reads the ferrets that are still running before the ones that stopped', async () => {
    const w = new World();
    for (const name of ['old1', 'live1', 'old2', 'live2']) w.sizes.set(name, MiB);
    w.states.set('old1', 'stopped');
    w.states.set('old2', 'stopped');
    w.reader.spend(['old1', 'live1', 'old2', 'live2']);
    await w.settle();
    expect(w.log.filter(line => line.startsWith('read:')).map(line => line.split(':')[1])).toEqual([
      'live1',
      'live2',
      'old1',
      'old2',
    ]);
  });

  test('says a transcript that cannot be read, and tries again only after a while', async () => {
    const w = new World();
    w.sizes.set('none', 0);
    w.sizes.delete('none');
    w.refused.set('odd', 'unsupported');
    w.sizes.set('odd', MiB);
    w.reader.spend(['none', 'odd']);
    await w.settle();
    const answer = w.reader.spend(['none', 'odd']);
    expect(answer.get('none')).toMatchObject({ status: 'unreadable', note: expect.stringContaining('no transcript') });
    expect(answer.get('odd')).toMatchObject({
      status: 'unreadable',
      note: expect.stringContaining('no per-turn numbers'),
    });
    expect(w.reader.busy).toBe(false);
    w.now += SPEND_LIMITS.retryMs;
    w.reader.spend(['odd']);
    expect(w.reader.busy).toBe(true);
    await w.settle();
  });

  test('a price list or ferret list that cannot be read never makes a wrong number', async () => {
    const w = new World();
    w.sizes.set('a', MiB);
    w.ratesFail = true;
    w.listFails = true;
    w.reader.spend(['a']);
    await w.settle();
    expect(w.spendOf('a')).toMatchObject({ status: 'pending', note: expect.stringContaining('price list') });
    w.ratesFail = false;
    w.now += 1;
    // Pending sessions are asked for again on every call, so the next one succeeds.
    w.reader.spend(['a']);
    await w.settle();
    expect(w.spendOf('a')).toMatchObject({ status: 'read' });
  });

  test('keeps a bounded number of sessions in memory and forgets the one asked for longest ago', async () => {
    const w = new World();
    const sessions = Array.from({ length: SPEND_LIMITS.kept + 1 }, (_, n) => `s${String(n)}`);
    for (const session of sessions) w.sizes.set(session, 1);
    w.reader.spend(sessions.slice(0, 1_000));
    w.reader.spend(sessions.slice(1_000));
    await w.settle();
    expect(w.reader.spend(['s0']).get('s0')).toMatchObject({ status: 'pending' });
    expect(w.reader.spend([sessions.at(-1) as string]).get(sessions.at(-1) as string)).toMatchObject({
      status: 'read',
    });
  });

  test('tells a caller when the queue of the background reader is full, and asks again on the next call', () => {
    const w = new World();
    const sessions = Array.from({ length: SPEND_LIMITS.queued + 5 }, (_, n) => `q${String(n)}`);
    const answer = w.reader.spend(sessions);
    const full = [...answer.values()].filter(entry => entry.status === 'pending' && entry.note.includes('is full'));
    expect(full.length).toBe(5);
  });

  test('an unexpected failure of the reader leaves sessions as they were and never reaches the caller', async () => {
    const w = new World();
    w.sizes.set('a', MiB);
    const broken = new SessionSpendReader({
      reads: { read: async () => Promise.reject(new Error('boom')) } as never,
      list: async () => [],
      rates: async () => CATALOG,
      nowMs: () => w.now,
      yieldToLoop: async () => undefined,
    });
    expect(broken.spend(['a']).get('a')).toMatchObject({ status: 'pending' });
    for (let rounds = 0; rounds < 50 && broken.busy; rounds += 1) await new Promise(resolve => setTimeout(resolve, 0));
    expect(broken.spend(['a']).get('a')).toMatchObject({ status: 'pending' });
  });

  test('a loop that cannot give way ends the reader quietly: sessions stay pending and the next call starts it again', async () => {
    const w = new World();
    let failing = true;
    const reader = new SessionSpendReader({
      reads: w.reads,
      list: async () => [],
      rates: async () => CATALOG,
      nowMs: () => w.now,
      yieldToLoop: async () => {
        if (failing) throw new Error('no loop');
      },
    });
    w.sizes.set('a', MiB);
    expect(reader.spend(['a']).get('a')).toMatchObject({ status: 'pending' });
    for (let rounds = 0; rounds < 50 && reader.busy; rounds += 1) await new Promise(resolve => setTimeout(resolve, 0));
    failing = false;
    reader.spend(['a']);
    for (let rounds = 0; rounds < 200 && reader.busy; rounds += 1) await new Promise(resolve => setTimeout(resolve, 0));
    expect(reader.spend(['a']).get('a')).toMatchObject({ status: 'read' });
  });
});

test('a persistent cache admission refusal lets the spend worker go idle without replaying a prefix', async () => {
  // Arrange
  let pages = 0;
  const reads = new FoldReads({
    events: async (_ferret, options) => {
      const from = options.from ?? 0;
      if (options.validateOnly)
        return ok({ v: 1, spendFromOffset: 0, file: 'f', from, end: from, size: 1024 * MiB, events: [] });
      pages++;
      return ok({
        v: 1,
        spendFromOffset: 0,
        file: 'f',
        from,
        end: from + 4 * MiB,
        size: 1024 * MiB,
        events: [usage(pages)],
      });
    },
    store: { read: async () => undefined, write: async () => false },
    nowMs: () => 0,
    yieldToLoop: async () => undefined,
    pageBytes: 4 * MiB,
  });
  const reader = new SessionSpendReader({
    reads,
    list: async () => [],
    rates: async () => CATALOG,
    nowMs: () => 0,
    yieldToLoop: async () => undefined,
  });
  // Act
  reader.spend(['refused']);
  for (let n = 0; n < 200 && reader.busy; n++) await new Promise(resolve => setTimeout(resolve, 0));
  // Assert
  expect(reader.busy).toBe(false);
  expect(pages).toBe(1);
  expect(reader.spend(['refused']).get('refused')).toMatchObject({
    status: 'partial',
    note: expect.stringContaining('memory share'),
  });
});

test('an evicted continuation that restarts at the same prefix never requeues itself forever', async () => {
  // Arrange: writes succeed, but a competing LRU working set has evicted the checkpoint before each pass.
  let pages = 0;
  const reads = new FoldReads({
    events: async (_ferret, options) => {
      const from = options.from ?? 0;
      if (options.validateOnly)
        return ok({ v: 1, spendFromOffset: 0, file: 'f', from, end: from, size: 1024 * MiB, events: [] });
      pages++;
      return ok({
        v: 1,
        spendFromOffset: 0,
        file: 'f',
        from,
        end: from + 4 * MiB,
        size: 1024 * MiB,
        events: [usage(pages)],
      });
    },
    store: { read: async () => undefined, write: async () => true },
    nowMs: () => 0,
    yieldToLoop: async () => undefined,
    pageBytes: 4 * MiB,
  });
  const reader = new SessionSpendReader({
    reads,
    list: async () => [],
    rates: async () => CATALOG,
    nowMs: () => 0,
    yieldToLoop: async () => undefined,
  });
  // Act
  reader.spend(['evicted']);
  for (let n = 0; n < 200 && reader.busy; n++) await new Promise(resolve => setTimeout(resolve, 0));
  // Assert
  expect(reader.busy).toBe(false);
  expect(pages).toBe(16);
  expect(reader.spend(['evicted']).get('evicted')).toMatchObject({
    status: 'partial',
    note: expect.stringContaining('forward progress'),
  });
});

test('a late pre-rewrite read cannot restore old spend after invalidation', async () => {
  // Arrange
  let release!: () => void;
  let started!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const entered = new Promise<void>(resolve => {
    started = resolve;
  });
  let invalidate: (session: string) => void = () => undefined;
  let calls = 0;
  const reads = {
    onInvalidated: (listener: typeof invalidate) => {
      invalidate = listener;
    },
    read: async () => {
      calls++;
      const fold = emptyFold();
      fold.totals.out = calls;
      if (calls === 1) {
        started();
        await gate;
      }
      return { fold, status: 'read', limited: false, note: undefined };
    },
  } as unknown as FoldReads;
  const reader = new SessionSpendReader({
    reads,
    list: async () => [],
    rates: async () => CATALOG,
    nowMs: () => 0,
    yieldToLoop: async () => undefined,
  });
  // Act
  reader.spend(['rewritten']);
  await entered;
  invalidate('rewritten');
  release();
  for (let n = 0; n < 200 && reader.busy; n++) await new Promise(resolve => setTimeout(resolve, 0));
  // Assert: no old numbers return; the next demand obtains the new revision.
  expect(reader.spend(['rewritten']).get('rewritten')).toMatchObject({ status: 'pending' });
  for (let n = 0; n < 200 && reader.busy; n++) await new Promise(resolve => setTimeout(resolve, 0));
  expect(reader.spend(['rewritten']).get('rewritten')).toMatchObject({ status: 'read', outputTokens: 2 });
});

describe('session spend, peeked without a read', () => {
  test('answers what was last read and asks for nothing: no queue, no transcript read, nothing remembered', async () => {
    // Arrange: one session read, one never asked for.
    const w = new World();
    w.sizes.set('read', 4 * MiB);
    w.sizes.set('cold', 4 * MiB);
    w.reader.spend(['read']);
    await w.settle();
    const reads = w.log.filter(line => line.startsWith('read:')).length;

    // Act
    const peeked = w.reader.peek(['read', 'cold', 'read']);

    // Assert
    expect(peeked.size).toBe(2);
    expect(peeked.get('read')).toMatchObject({ status: 'read', calls: 1 });
    expect(peeked.get('cold')).toMatchObject({ status: 'pending', note: expect.stringContaining('Not read yet') });
    expect(w.reader.busy).toBe(false);
    expect(w.log.filter(line => line.startsWith('read:'))).toHaveLength(reads);
    // Peeking again still reads nothing: the cold session was not queued by being looked at.
    w.reader.peek(['cold']);
    expect(w.reader.busy).toBe(false);
  });

  test('never serves figures read under another launch than the one named', async () => {
    const w = new World();
    w.sizes.set('a', 4 * MiB);
    w.reader.spend(['a']);
    await w.settle();

    // A fold read with no launch history is booked under the one generation that says so.
    const same = new Map([['a', generationKey(undefined)]]);
    expect(w.reader.peek(['a'], same).get('a')?.status).toBe('read');
    expect(w.reader.peek(['a']).get('a')?.status).toBe('read');
    const again = w.reader.peek(['a'], new Map([['a', 'launch-2']])).get('a');
    expect(again).toMatchObject({ status: 'pending', note: expect.stringContaining('launched again') });
    expect(w.reader.busy).toBe(false);
  });
});

describe('session spend, read to its end for the Insights index', () => {
  const foldAt = (offset: number, size: number): FerretFold => ({ ...emptyFold(), offset, size });
  const readerOver = (read: () => unknown, otherwise = false) =>
    new SessionSpendReader({
      reads: { read: async () => read(), pricedOtherwise: async () => otherwise, forget: () => undefined } as never,
      list: async () => [],
      rates: async () => CATALOG,
      nowMs: () => T0,
      yieldToLoop: async () => undefined,
    });

  test('a whole transcript gives its figure and the one model its requests ran on', async () => {
    const oneModel: FerretFold = {
      ...foldAt(10, 10),
      windows: { 'work|2026-12-20T00:00|claude-sonnet-5-5': { calls: 2, micros: 5, unpricedCalls: 0 } },
      totals: { ...emptyFold().totals, calls: 2 },
    };
    const reader = readerOver(() => ({ status: 'read', fold: oneModel, limited: false, stalled: false }));
    const whole = await reader.readWhole('s', CATALOG);
    expect(whole.spend).toMatchObject({ status: 'read' });
    expect(whole.model).toBe('claude-sonnet-5-5');
    expect(whole.toEnd).toBeUndefined();
    expect(reader.reachedEndOf('s')).toBe(true);
  });

  test('a conversation of failed answers only cost nothing, and says so only when every question was turned away at the door', async () => {
    const asked = (seconds: number, harness = false): ContextEvent => message(seconds, 'user', 10, harness);
    const away = (seconds: number): ContextEvent => ({ ...message(seconds, 'assistant', 10, true), turnedAway: true });
    const told = async (events: readonly ContextEvent[], over: Partial<FerretFold> = {}, status = 'read') => {
      const fold: FerretFold = { ...emptyFold(), ...over };
      foldEvents(fold, events, CATALOG);
      const reader = readerOver(() => ({ status, fold, limited: false, stalled: false }));
      return (await reader.readWhole('s', CATALOG)).turnedAway === true;
    };
    expect(await told([asked(1), away(2)])).toBe(true);
    expect(await told([asked(0, true), asked(1), away(2), asked(3), away(4)])).toBe(true);
    // Read whole or not at all.
    expect(await told([asked(1), away(2)], {}, 'partial')).toBe(false);
    // Nothing failed, or nothing is there.
    expect(await told([])).toBe(false);
    expect(await told([asked(1)])).toBe(false);
    // The last question has no answer, asked by a person or by the harness.
    expect(await told([asked(1), away(2), asked(3)])).toBe(false);
    expect(await told([asked(1), away(2), asked(3, true)])).toBe(false);
    // Stopped by the person in the middle of an answer ("interrupted" is a second message of theirs), then the login failed.
    expect(await told([asked(1), asked(2), asked(3), away(4)])).toBe(false);
    expect(await told([asked(1), asked(2, true), asked(3), away(4)])).toBe(false);
    // Any other answer, a tool call, thinking or a failed try, and a compaction.
    expect(await told([asked(1), message(2, 'assistant', 10), asked(3), away(4)])).toBe(false);
    expect(await told([asked(1), message(2, 'assistant', 10, true), asked(3), away(4)])).toBe(false);
    expect(await told([asked(1), call(2, 'c-1', 'Bash'), away(4)])).toBe(false);
    expect(await told([asked(1), { kind: 'other', offset: 2_000, length: 9 }, away(4)])).toBe(false);
    expect(await told([asked(1), compaction(2), away(4)])).toBe(false);
    // It went on after the login failed: its own figures stand.
    expect(await told([asked(1), away(2), asked(3), usage(4)])).toBe(false);
    expect(await told([asked(1), usage(2), away(3)])).toBe(false);
    // A copied conversation: what it brought along says nothing about it, and only what it was asked itself counts.
    expect(await told([asked(1), away(2)], { spendFromOffset: 5_000 })).toBe(false);
    expect(await told([asked(1), message(2, 'assistant', 10), asked(6), away(7)], { spendFromOffset: 5_000 })).toBe(
      true,
    );
    // Where its own part begins is not known: what came before is not left out.
    expect(await told([asked(1), message(2, 'assistant', 10), away(4)], { spendFromOffset: undefined })).toBe(false);
    const born = asked(5).at;
    expect(
      await told([asked(1), message(2, 'assistant', 10), asked(6), away(7)], {
        spendFromOffset: undefined,
        ...(born === undefined ? {} : { ownerCreatedAt: born }),
      }),
    ).toBe(false);
  });

  test('nothing of a counted ferret is kept: its fold is let go after the answer, also when the price list moved under it', async () => {
    for (const otherwise of [false, true]) {
      const steps: string[] = [];
      const reader = new SessionSpendReader({
        reads: {
          read: async () => {
            steps.push('read');
            return { status: 'read', fold: foldAt(10, 10), limited: false, stalled: false };
          },
          pricedOtherwise: async () => {
            steps.push('priced');
            return otherwise;
          },
          forget: () => steps.push('forget'),
        } as never,
        list: async () => [],
        rates: async () => CATALOG,
        nowMs: () => T0,
        yieldToLoop: async () => undefined,
      });
      await reader.readWhole('s', CATALOG);
      // The list is compared with the fold that is still held, and only then the fold goes.
      expect(steps.slice(-3)).toEqual(['read', 'priced', 'forget']);
    }
  });

  test('a floor read to the end of the transcript says so, and is not read again', async () => {
    const reader = readerOver(() => ({ status: 'partial', fold: foldAt(10, 10), limited: false, stalled: false }));
    const floor = await reader.readWhole('s', CATALOG);
    expect(floor.spend).toMatchObject({ status: 'partial' });
    expect(floor.toEnd).toBe(true);
    expect(floor.again).toBeUndefined();
  });

  test('a pause at a record that is not whole is a floor to be read again', async () => {
    const reader = readerOver(() => ({ status: 'partial', fold: foldAt(5, 10), limited: false, stalled: true }));
    const paused = await reader.readWhole('s', CATALOG);
    expect(paused).toMatchObject({ toEnd: true, again: true });
    expect(paused.spend).toMatchObject({ status: 'partial' });
  });

  test('a read that makes no progress ends with what it has, and one that never ends gives up after a fixed number of bites', async () => {
    const stuck = readerOver(() => ({ status: 'partial', fold: foldAt(5, 10), limited: true, stalled: false }));
    const noProgress = await stuck.readWhole('s', CATALOG);
    expect(noProgress.spend).toMatchObject({ status: 'partial' });
    expect(noProgress.toEnd).toBeUndefined();
    let offset = 0;
    let bites = 0;
    const slow = readerOver(() => {
      bites += 1;
      offset += 1;
      return { status: 'partial', fold: foldAt(offset, 10_000), limited: true, stalled: false };
    });
    const endless = await slow.readWhole('s', CATALOG);
    expect(endless.spend).toMatchObject({ status: 'partial' });
    expect(bites).toBe(128);
  });

  test('a transcript that is changed while it is read, or a price list that changes under it, gives no figure', async () => {
    const changed = readerOver(() => Promise.reject(new Error('rewritten')));
    expect((await changed.readWhole('s', CATALOG)).spend).toMatchObject({ status: 'unreadable' });
    const otherList = readerOver(
      () => ({ status: 'read', fold: foldAt(10, 10), limited: false, stalled: false }),
      true,
    );
    expect((await otherList.readWhole('s', CATALOG)).spend).toMatchObject({
      status: 'unreadable',
      note: 'The price list changed while it was read.',
    });
  });
});
