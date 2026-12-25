import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import { err, ok } from '@ferretry/std';
import type { SessionSpend } from '../../../contract/index.ts';
import { ContextAnalyzer } from '../../../daemon/lib/context/analyzer.ts';
import { FoldReads, type FoldStore, generationKey } from '../../../daemon/lib/context/fold-reads.ts';
import { emptyFold, type FerretFold } from '../../../daemon/lib/context/fold-state.ts';
import { SessionSpendReader, SPEND_LIMITS } from '../../../daemon/lib/context/session-spend.ts';
import { CATALOG, message, T0, usage } from '../../support/context-fixtures.ts';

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
  /** Set by a test: every transcript read waits here first, so a read can be made to take as long as the test says. */
  slow: (() => Promise<void>) | undefined;

  readonly store: FoldStore = {
    read: async ferret => this.stored.get(ferret),
    write: async (ferret, fold) => void this.stored.set(ferret, JSON.parse(JSON.stringify(fold)) as FerretFold),
  };

  readonly reads = new FoldReads({
    events: async (ferret, options) => {
      if (this.slow !== undefined && !options.validateOnly) await this.slow();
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

describe('an old figure of a running ferret is never passed off as a current one', () => {
  test('a price list that cannot be read keeps the figure AND its old time, says why, and is asked again until it can', async () => {
    const w = new World();
    w.sizes.set('a', 4 * MiB);
    w.reader.spend(['a']);
    await w.settle();
    const good = w.spendOf('a');
    expect(good).toMatchObject({ status: 'read', readAtMs: T0 });
    // Three minutes later the price list is gone: the same ask must not make the figure look fresh.
    w.ratesFail = true;
    w.now += 180_000;
    w.reader.spend(['a']);
    await w.settle();
    const old = w.spendOf('a');
    expect(old).toMatchObject({ status: 'read', readAtMs: T0, incompleteBecause: 'price-list' });
    expect(old.status === 'read' ? old.cost : undefined).toEqual(good.status === 'read' ? good.cost : undefined);
    // It is asked again by itself; when the price list is back the figure is current and the reason is gone.
    w.now += 20_000;
    w.ratesFail = false;
    w.reader.spend(['a']);
    await w.settle();
    const back = w.spendOf('a');
    expect(back).toMatchObject({ status: 'read', readAtMs: w.now });
    expect(back).not.toHaveProperty('incompleteBecause');
  });

  test('a ferret that runs and is asked for while hundreds of stopped ones are queued is read within a few picks, and every one is read in the end', async () => {
    const w = new World();
    for (let n = 0; n < 300; n += 1) {
      w.sizes.set(`stopped-${String(n)}`, 4 * MiB);
      w.states.set(`stopped-${String(n)}`, 'stopped');
    }
    w.sizes.set('member', 4 * MiB);
    w.reader.spend([...w.sizes.keys()].filter(name => name !== 'member'));
    // The reader is partway through: the member is asked for NOW, behind the whole queue of the first call.
    while (w.log.filter(line => line.startsWith('read:')).length < 5)
      await new Promise(resolve => setImmediate(resolve));
    const askedAfter = w.log.filter(line => line.startsWith('read:')).length;
    w.reader.spend(['member']);
    await w.settle();
    const reads = w.log.filter(line => line.startsWith('read:'));
    const at = reads.findIndex(line => line.startsWith('read:member:'));
    expect(at).toBeGreaterThanOrEqual(0);
    expect(at - askedAfter).toBeLessThanOrEqual(8);
    for (let n = 0; n < 300; n += 1) expect(w.spendOf(`stopped-${String(n)}`).status).toBe('read');
  });

  test('a steady stream of running ferrets never starves a stopped one', async () => {
    const w = new World();
    w.sizes.set('stopped', 4 * MiB);
    w.states.set('stopped', 'stopped');
    for (let n = 0; n < 12; n += 1) w.sizes.set(`run-${String(n)}`, 4 * MiB);
    w.reader.spend([...w.sizes.keys()]);
    await w.settle();
    expect(w.spendOf('stopped').status).toBe('read');
    const first = w.log.findIndex(line => line.startsWith('read:stopped:'));
    expect(first).toBeGreaterThanOrEqual(0);
  });

  test('an idle running ferret stays read and fresh for half an hour of asking every 15 seconds', async () => {
    const w = new World();
    w.sizes.set('idle', 4 * MiB);
    w.reader.spend(['idle']);
    await w.settle();
    for (let look = 0; look < 120; look += 1) {
      w.now += 15_000;
      const asked = w.reader.spend(['idle']).get('idle');
      expect(asked?.status).toBe('read');
      expect(w.now - ((asked as { readAtMs?: number }).readAtMs ?? 0)).toBeLessThan(40_000);
      await w.settle();
    }
  });
});

describe('the money look is read before every page and list', () => {
  /** One read per three seconds (every read takes 3 s), a page asking for `others` every second, a loop's members asked for first. */
  async function simulate(others: readonly string[], stopped: readonly string[], minutes: number) {
    const w = new World();
    const members = ['member-1', 'member-2', 'member-3', 'member-4'];
    for (const name of [...members, ...others, ...stopped]) w.sizes.set(name, 4 * MiB);
    for (const name of stopped) w.states.set(name, 'stopped');
    const slots: (() => void)[] = [];
    w.slow = async () => await new Promise<void>(resolve => slots.push(resolve));
    const ageOf = (name: string): number | undefined => {
      const answer = w.reader.peek([name]).get(name);
      return answer !== undefined && 'readAtMs' in answer && answer.readAtMs !== undefined
        ? w.now - answer.readAtMs
        : undefined;
    };
    let memberAge = 0;
    let otherAge = 0;
    for (let second = 1; second <= minutes * 60; second += 1) {
      w.now += 1000;
      // A page asks for every running ferret and the stopped ones at the same moment, every second, and says nothing of "first".
      w.reader.spend([...others, ...stopped]);
      if (second % 15 === 0) for (const name of members) w.reader.spend([name], undefined, { first: true });
      else if (second === 1) for (const name of members) w.reader.spend([name], undefined, { first: true });
      if (second % 3 === 0) slots.shift()?.();
      for (let hop = 0; hop < 4; hop += 1) await new Promise(resolve => setImmediate(resolve));
      // The first minutes are start-up (nothing was read yet): the ages count from the first full minute.
      if (second > 120) {
        for (const name of members) memberAge = Math.max(memberAge, ageOf(name) ?? Number.POSITIVE_INFINITY);
        for (const name of others) otherAge = Math.max(otherAge, ageOf(name) ?? 0);
      }
    }
    // Nobody is left unread: every one of the others has been read at least once by the end.
    const unread = others.filter(name => ageOf(name) === undefined).length;
    w.slow = undefined;
    for (const release of slots) release();
    return { w, memberAge, otherAge, unread };
  }

  test('40 running ferrets asked for every second, 4 members of one loop, 15 minutes: no member is ever older than 75 s', async () => {
    const others = Array.from({ length: 40 }, (_, n) => `running-${String(n)}`);
    const { memberAge, otherAge, unread } = await simulate(others, [], 15);
    console.log(
      `highest age of a member's figure: ${String(memberAge / 1000)} s; of any of the 40 others: ${String(otherAge / 1000)} s; others never read: ${String(unread)}`,
    );
    expect(memberAge).toBeLessThan(75_000);
    // The others are not starved: every one is read within the quarter hour, and the age of the oldest is printed.
    expect(unread).toBe(0);
  }, 120_000);

  test('100 running and 300 stopped asked for every second: the same', async () => {
    const others = Array.from({ length: 100 }, (_, n) => `running-${String(n)}`);
    const stopped = Array.from({ length: 300 }, (_, n) => `stopped-${String(n)}`);
    const { memberAge, otherAge, unread } = await simulate(others, stopped, 15);
    console.log(
      `highest age of a member's figure: ${String(memberAge / 1000)} s; of any of the 100 others: ${String(otherAge / 1000)} s; others never read: ${String(unread)}`,
    );
    expect(memberAge).toBeLessThan(75_000);
  }, 120_000);

  test('a member that started since the last roster read is read as a running ferret, never left for the five minutes of a stopped one', async () => {
    const w = new World();
    w.sizes.set('late', 4 * MiB);
    // The roster the reader holds is older than the start: it still calls the member stopped.
    w.states.set('late', 'stopped');
    w.reader.spend(['late'], undefined, { first: true });
    await w.settle();
    for (let look = 1; look <= 6; look += 1) {
      w.now += 15_000;
      w.reader.spend(['late'], undefined, { first: true });
      await w.settle();
    }
    // In 90 seconds it was read again and again (running: every 10 s), not once (stopped: every five minutes).
    expect(w.log.filter(line => /^(read|probe):late:/u.test(line)).length).toBeGreaterThan(3);
  });

  test('a figure under 30 seconds old that is asked for first stands in the ordinary order; an older one goes ahead of the others', async () => {
    const w = new World();
    const others = Array.from({ length: 6 }, (_, n) => `other-${String(n)}`);
    for (const name of ['a', ...others]) w.sizes.set(name, 4 * MiB);
    w.reader.spend(['a']);
    await w.settle();
    for (const age of [11_000, 40_000]) {
      w.now += age;
      w.log.length = 0;
      w.reader.spend(others);
      w.reader.spend(['a'], undefined, { first: true });
      await w.settle();
      const reads = w.log.filter(line => line.startsWith('read:'));
      const at = reads.findIndex(line => line.startsWith('read:a:'));
      // Fresh: behind the ferrets nobody has read yet. Old: ahead of them.
      if (age < 30_000) expect(at).toBe(reads.length - 1);
      else expect(at).toBe(0);
      w.now += 1_000;
    }
  });

  test('a full queue of lists does not turn a member away: asked for first it pushes out the last one that is not, and is read within four picks', async () => {
    const w = new World();
    const lists = Array.from({ length: 2_049 }, (_, n) => `list-${String(n).padStart(4, '0')}`);
    for (const name of [...lists, 'member']) w.sizes.set(name, 1 * MiB);
    for (const name of lists) w.states.set(name, 'working');
    // Nothing reads yet (the first read hangs), so the lists fill the queue to its limit.
    const slots: (() => void)[] = [];
    w.slow = async () => await new Promise<void>(resolve => slots.push(resolve));
    w.reader.spend(lists);
    // The first read has taken one off the queue: ask for the last list again, so 2,048 wait.
    for (let hop = 0; hop < 6; hop += 1) await new Promise(resolve => setImmediate(resolve));
    w.reader.spend([lists[2_048] ?? '']);
    // A list asked for again is turned away like before; the member asked for first is not.
    const turnedAway = w.reader.spend(['member']).get('member');
    expect(turnedAway).toMatchObject({ status: 'pending', note: expect.stringContaining('full') });
    const taken = w.reader.spend(['member'], undefined, { first: true }).get('member');
    expect(taken).toMatchObject({ status: 'pending', note: expect.stringContaining('queued') });
    w.log.length = 0;
    w.slow = undefined;
    for (const release of slots) release();
    for (let hop = 0; hop < 60; hop += 1) await new Promise(resolve => setImmediate(resolve));
    const reads = w.log.filter(line => line.startsWith('read:'));
    expect(reads.findIndex(line => line.startsWith('read:member:'))).toBeLessThan(4);
  });

  test('a long conversation of a member is read bite after bite and stays first until it is whole: no figure of it is older than 75 s on the way', async () => {
    const w = new World();
    const others = Array.from({ length: 40 }, (_, n) => `running-${String(n)}`);
    for (const name of others) w.sizes.set(name, 4 * MiB);
    w.sizes.set('member', 250 * MiB);
    const slots: (() => void)[] = [];
    w.slow = async () => await new Promise<void>(resolve => slots.push(resolve));
    let highest = 0;
    let whole = false;
    for (let second = 1; second <= 15 * 60 && !whole; second += 1) {
      w.now += 1000;
      w.reader.spend(others);
      if (second === 1 || second % 15 === 0) w.reader.spend(['member'], undefined, { first: true });
      // Each page read takes 3 s.
      if (second % 3 === 0) slots.shift()?.();
      for (let hop = 0; hop < 4; hop += 1) await new Promise(resolve => setImmediate(resolve));
      const figure = w.reader.peek(['member']).get('member');
      if (figure !== undefined && 'readAtMs' in figure && figure.readAtMs !== undefined && second > 20)
        highest = Math.max(highest, w.now - figure.readAtMs);
      whole = figure?.status === 'read';
    }
    w.slow = undefined;
    for (const release of slots) release();
    console.log(
      `longest age of the member's figure while it was read bite by bite: ${String(highest / 1000)} s; whole: ${String(whole)}`,
    );
    expect(highest).toBeLessThan(75_000);
    // Behind forty others each bite waits again: the 250 MB are not whole within the quarter hour.
    expect(whole).toBe(true);
  }, 120_000);
});
