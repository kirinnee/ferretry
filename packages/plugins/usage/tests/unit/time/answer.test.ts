import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { ContextEvent, ContextEventPage } from '@ferretry/plugin-conversation/contract';
import { err, ok } from '@ferretry/std';
import { TimeAnalysisSchema, TIME_LIMITS } from '../../../contract/index.ts';
import { MemoryFoldCache } from '../../../daemon/lib/context/fold-cache.ts';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';
import { CONTEXT_LIMITS } from '../../../daemon/lib/context/analyzer.ts';
import { TimeAnalyzer } from '../../../daemon/lib/time/analyzer.ts';
import { foldSpans, type Span } from '../../../daemon/lib/time/spans.ts';
import { estimatedTimeBytes, TIME_CACHE_LIMITS, TimeFoldCache } from '../../../daemon/lib/time/cache.ts';
import { emptyTime, foldTime } from '../../../daemon/lib/time/fold.ts';
import { CATALOG, T0 } from '../../support/context-fixtures.ts';
import { Scenario } from '../../support/time-fixtures.ts';

const lead = 'lead' as FerretId;
const summary = (state: FerretSummary['state']): FerretSummary =>
  ({ id: lead, name: 'lead', harness: 'claude-code', createdAt: new Date(T0).toISOString(), state }) as FerretSummary;

/** A ferret whose transcript is one page; the analyzer and Context's own reader both read it. */
function rig(events: readonly ContextEvent[], state: FerretSummary['state'] = 'stopped', now = T0 + 10_000_000) {
  const end = events.length * 100;
  const asked: { from?: number }[] = [];
  const read = async (_ferret: string, options: { from?: number } = {}) => {
    asked.push(options);
    const from = options.from ?? 0;
    const page: ContextEventPage = {
      v: 1,
      spendFromOffset: 0,
      file: 'file-1',
      checkpoint: 'c',
      from,
      end,
      size: end,
      events: from >= end ? [] : events,
    };
    return ok(page);
  };
  const store = new MemoryFoldCache();
  const clock = { nowMs: () => now, yieldToLoop: async () => undefined };
  const costs = new FoldReads({
    events: read,
    store,
    nowMs: clock.nowMs,
    yieldToLoop: clock.yieldToLoop,
    pageBytes: 1 << 20,
  });
  const cache = new TimeFoldCache();
  const analyzer = new TimeAnalyzer({
    events: read,
    costs,
    cache,
    get: async () => summary(state),
    rates: async () => CATALOG,
    ...clock,
  });
  return { analyzer, asked, costs, cache };
}

/** The same ferret, but its transcript is longer than the one read the limit allows: the first page ends before the file does. */
function rigStopped(events: readonly ContextEvent[], state: FerretSummary['state'], now: number): TimeAnalyzer {
  const end = events.length * 100;
  const read = async (_ferret: string, options: { from?: number } = {}) => {
    const from = options.from ?? 0;
    return ok({
      v: 1,
      spendFromOffset: 0,
      file: 'file-1',
      checkpoint: 'c',
      from,
      end: from === 0 ? end : from,
      size: end * 3,
      events: from === 0 ? events : [],
    } as ContextEventPage);
  };
  const clock = { nowMs: () => now, yieldToLoop: async () => undefined };
  const costs = new FoldReads({
    events: read,
    store: new MemoryFoldCache(),
    nowMs: clock.nowMs,
    yieldToLoop: clock.yieldToLoop,
    pageBytes: 1 << 20,
  });
  return new TimeAnalyzer({
    events: read,
    costs,
    cache: new TimeFoldCache(),
    get: async () => summary(state),
    rates: async () => CATALOG,
    ...clock,
  });
}

const cacheWrite = { cacheWrite: 5_000, cacheWrite5m: 5_000, input: 20, cacheRead: 0 };

/** Two requests ten minutes apart: the second pays to write the cache again. */
const costly = (): ContextEvent[] =>
  new Scenario()
    .person(0)
    .reply(2, cacheWrite)
    .call(3, 'a', 'Bash', { command: 'sleep' })
    .result(600, 'a')
    .reply(603, cacheWrite)
    .reply(605, { cacheWrite: 0, cacheWrite5m: 0, cacheRead: 5_000, input: 20 })
    .person(2_000).events;

describe('the answer for one ferret', () => {
  test('is the contract, adds up to the wall, and names the wait that made the next request pay again', async () => {
    const { analyzer } = rig(costly());
    const answer = await analyzer.analyze(lead, {}, { breakdown: true });
    expect(TimeAnalysisSchema.parse(answer)).toEqual(answer);
    // the exact sum is sent only to a page that asked for it
    expect((await analyzer.analyze(lead, {})).breakdown).toBeUndefined();
    expect(answer.status).toBe('read');
    expect(answer.live).toBe(false);
    expect(answer.wallMs).toBe(2_000_000);
    expect(answer.totals.reduce((sum, row) => sum + row.ms, 0)).toBe(answer.wallMs);
    expect(answer.totals[0]).toMatchObject({ kind: 'idle', waiting: true });
    // the exact sum by what it did adds up to the same wall and names the sleep
    expect(answer.breakdown?.reduce((sum, row) => sum + row.ms, 0)).toBe(answer.wallMs);
    expect(answer.breakdown).toContainEqual({
      kind: 'sleep',
      waiting: true,
      command: 'sleep',
      tool: 'Bash',
      ms: 597_000,
      count: 1,
    });
    expect(answer.breakdown?.length).toBeLessThanOrEqual(TIME_LIMITS.breakdown);
    expect(answer.longestWaits[0]).toMatchObject({ kind: 'idle', from: 605_000, to: 2_000_000 });
    expect(answer.cost.parts.rebuilt).toBeGreaterThan(0);
    expect(answer.turnsTotal).toBe(2);
  });

  test('a ferret that only printed files (command word read) still gets an answer the contract accepts, as another command', async () => {
    const events = new Scenario()
      .person(0)
      .reply(2)
      .call(3, 'a', 'Bash', { command: 'read' })
      .result(9, 'a')
      .call(10, 'bg', 'Bash', { command: 'read' })
      .result(11, 'bg', { background: 'h1' })
      .reply(12).events;
    const answer = await rig(events).analyzer.analyze(lead, {});
    expect(TimeAnalysisSchema.parse(answer)).toEqual(answer);
    expect(answer.totals.find(row => row.kind === 'command')?.ms).toBe(7_000);
    expect(JSON.stringify(answer)).not.toContain('"command":"read"');
  });

  test('a command word read on a command left running, and on a poll that starts another, never reaches the answer', async () => {
    const events = new Scenario()
      .person(0)
      .reply(2)
      .call(3, 'bg', 'Bash', { command: 'read' })
      .result(4, 'bg', { background: 'h1' })
      .reply(5)
      .person(30, 'harness', { ended: { task: 'h1', failed: false } })
      .reply(31)
      .call(32, 'x', 'exec', { command: 'read' })
      .result(33, 'x', { running: 'h2' })
      .call(34, 'p', 'exec', { command: 'read', polls: 'h2', alsoPolls: ['h3'], starts: true })
      .result(40, 'p', { running: 'h4', alsoRunning: ['h5'] })
      .reply(41).events;
    const answer = await rig(events).analyzer.analyze(lead, {});
    expect(TimeAnalysisSchema.parse(answer)).toEqual(answer);
    expect(JSON.stringify(answer)).not.toContain('"command":"read"');
    expect(answer.beside.length).toBeGreaterThan(0);
  });

  test('takes its cost from Context’s fold: the same number to the micro, and the four parts add up exactly', async () => {
    const { analyzer, costs } = rig(costly());
    const answer = await analyzer.analyze(lead, {});
    const context = await costs.read(lead, CATALOG, false, { bytes: 1 << 30, deadline: Number.MAX_SAFE_INTEGER });
    expect(answer.cost.usdMicros).toBe(context.fold.totals.costMicros);
    expect(answer.cost.usdMicros).toBeGreaterThan(0);
    const sum = (parts: { cached: number; rebuilt: number; fresh: number; output: number }): number =>
      parts.cached + parts.rebuilt + parts.fresh + parts.output;
    expect(sum(answer.cost.parts)).toBe(answer.cost.usdMicros);
    for (const turn of answer.turns)
      expect(sum(turn.parts ?? { cached: 0, rebuilt: 0, fresh: 0, output: 0 })).toBe(turn.usdMicros ?? 0);
  });

  test('says "unpriced" with Context’s own sentence, never a made-up 0', async () => {
    const events = new Scenario().person(0).reply(2, { model: 'mystery-model' }).events;
    const answer = await rig(events).analyzer.analyze(lead, {});
    expect(answer.turns[0]).toMatchObject({
      usdMicros: null,
      parts: null,
      why: expect.stringContaining('mystery-model'),
    });
    expect(answer.cost).toMatchObject({
      usdMicros: 0,
      unpricedCalls: 1,
      why: expect.stringContaining('mystery-model'),
    });
  });

  test('a read the limit stopped ends at the last event it read, never at now, and never counts unread time', async () => {
    const events = new Scenario().person(0).reply(2).events;
    const answer = await rigStopped(events, 'working', T0 + 60_000).analyze(lead, {});
    expect(answer).toMatchObject({ status: 'partial', live: false, wallMs: 2_000 });
    expect(answer.cut).toContain('time');
    expect(answer.totals.reduce((sum, row) => sum + row.ms, 0)).toBe(2_000);
  });

  test('says which part was cut: nothing when whole, only the cost when only Context’s read stopped', async () => {
    const events = new Scenario().person(0).reply(2).events;
    const whole = await rig(events).analyzer.analyze(lead, {});
    expect(whole).toMatchObject({ status: 'read', cut: [] });
    const { costs } = rig(events);
    const real = costs.read.bind(costs);
    const costCut = new TimeAnalyzer({
      events: async (_ferret: string, options: { from?: number } = {}) => {
        const from = options.from ?? 0;
        return ok({
          v: 1,
          spendFromOffset: 0,
          file: 'file-1',
          checkpoint: 'c',
          from,
          end: events.length * 100,
          size: events.length * 100,
          events: from === 0 ? events : [],
        } as ContextEventPage);
      },
      costs: {
        read: async (...args: Parameters<typeof real>) => ({
          ...(await real(...args)),
          status: 'partial' as const,
          note: 'Context stopped early.',
        }),
      } as never,
      cache: new TimeFoldCache(),
      get: async () => summary('stopped'),
      rates: async () => CATALOG,
      nowMs: () => T0 + 10_000_000,
      yieldToLoop: async () => undefined,
    });
    const answer = await costCut.analyze(lead, {});
    expect(answer).toMatchObject({ status: 'partial', cut: ['cost'] });
    expect(answer.cost.why).toContain('Context stopped early.');
  });

  test('an unknown cost always says why: a cost read that stopped is never a bare $0.00', async () => {
    const events = new Scenario().person(0).reply(2).events;
    const answer = await rigStopped(events, 'stopped', T0 + 60_000).analyze(lead, {});
    expect(answer.cost.why).toEqual(expect.any(String));
  });

  test('a live ferret that finished its turn has been waiting for you since, not "none"', async () => {
    const events = new Scenario().person(0).reply(2).events;
    const answer = await rig(events, 'idle', T0 + 60_000).analyzer.analyze(lead, {});
    expect(answer.totals).toContainEqual({ kind: 'idle', waiting: true, ms: 58_000 });
    expect(answer.totals.some(row => row.kind === 'none')).toBe(false);
  });

  test('says when the turn list is cut: only the newest turns are listed, the totals count all', async () => {
    const s = new Scenario();
    for (let n = 0; n < 340; n += 1) s.person(n * 10).reply(n * 10 + 2);
    const answer = await rig(s.events).analyzer.analyze(lead, {});
    expect(answer.turnsTotal).toBeGreaterThan(answer.turns.length);
    expect(answer.status).toBe('partial');
    expect(answer.cut).toEqual(['turns']);
    expect(answer.note).toContain('newest');
  });

  test('a live ferret runs to now and says so; one that stopped ends at its last event', async () => {
    const events = new Scenario().person(0).reply(2).events;
    const live = await rig(events, 'working', T0 + 60_000).analyzer.analyze(lead, {});
    expect(live).toMatchObject({ live: true, wallMs: 60_000 });
    const stopped = await rig(events, 'stopped', T0 + 60_000).analyzer.analyze(lead, {});
    expect(stopped).toMatchObject({ live: false, wallMs: 2_000 });
  });

  test('reads on from where it stopped, and starts over when the file is not the one its offsets name', async () => {
    const { analyzer, asked } = rig(costly());
    await analyzer.analyze(lead, {});
    await analyzer.analyze(lead, {});
    expect(asked.map(options => options.from ?? 0)).toContain(costly().length * 100);
    const stale = new TimeAnalyzer({
      events: async (_ferret, options) =>
        options.from === 0 || options.from === undefined
          ? ok({ v: 1, file: 'f', from: 0, end: 100, size: 100, spendFromOffset: 0, events: [] } as ContextEventPage)
          : err({ code: 'log_cursor_stale', message: 'replaced' }),
      costs: {
        read: async () => {
          throw new Error('no cost');
        },
      },
      cache: new TimeFoldCache(),
      get: async () => summary('stopped'),
      rates: async () => CATALOG,
      nowMs: () => T0,
      yieldToLoop: async () => undefined,
    });
    expect((await stale.analyze(lead, {})).status).toBe('partial');
  });

  test('a transcript that cannot be read is said so, not shown empty', async () => {
    const analyzer = new TimeAnalyzer({
      events: async () => err({ code: 'not_found', message: 'none' }),
      costs: {
        read: async () => {
          throw new Error('none');
        },
      },
      cache: new TimeFoldCache(),
      get: async () => summary('stopped'),
      rates: async () => CATALOG,
      nowMs: () => T0,
      yieldToLoop: async () => undefined,
    });
    expect(await analyzer.analyze(lead, {})).toMatchObject({
      status: 'unreadable',
      wallMs: 0,
      note: expect.stringContaining('no timeline'),
    });
  });
});

describe('the window', () => {
  const many = (): ContextEvent[] => {
    const s = new Scenario().person(0);
    for (let n = 0; n < 2_500; n += 1)
      s.call(1 + n * 2, `c${String(n)}`, 'Bash', { command: n % 3 === 0 ? 'test' : 'git' }).result(
        2 + n * 2,
        `c${String(n)}`,
      );
    return s.events;
  };

  test('folds what is narrower than 1/1500 of it, keeps the totals whole, and cuts to a part on request', async () => {
    const { analyzer } = rig(many());
    const whole = await analyzer.analyze(lead, {}, { breakdown: true });
    expect(whole.main.length).toBeLessThanOrEqual(TIME_LIMITS.spans);
    expect(whole.main.some(span => span.folded !== undefined)).toBe(true);
    expect(whole.main.reduce((sum, span) => sum + span.to - span.from, 0)).toBe(whole.wallMs);
    const part = await analyzer.analyze(lead, { from: 1_000_500, to: 1_010_500 }, { breakdown: true });
    expect(part.window).toEqual({ from: 1_000_500, to: 1_010_500 });
    expect(part.main.some(span => span.tool !== undefined)).toBe(true);
    // every span that touches the window comes back with its true from and to: the first starts before it and the last ends after
    expect(part.main.every(span => span.to > 1_000_500 && span.from < 1_010_500)).toBe(true);
    expect((part.main[0] as { from: number }).from).toBeLessThan(1_000_500);
    expect((part.main.at(-1) as { to: number }).to).toBeGreaterThan(1_010_500);
    // the totals are the window's own and add up to it
    expect(part.totals.reduce((sum, row) => sum + row.ms, 0)).toBe(10_000);
    expect(whole.totals.reduce((sum, row) => sum + row.ms, 0)).toBe(whole.wallMs);
    // the breakdown is the whole timeline whatever the window, so folding spans never changes it
    expect(part.breakdown).toEqual(whole.breakdown);
    expect(whole.breakdown?.reduce((sum, row) => sum + row.ms, 0)).toBe(whole.wallMs);
  });
});

describe('the cache', () => {
  test('keeps at most 64 ferrets and 64 MB, the least recently read going first, and drops one nobody asked for in 15 minutes', () => {
    let now = 0;
    const cache = new TimeFoldCache(() => now);
    for (let n = 0; n < 80; n += 1) cache.set(`f${String(n)}`, emptyTime());
    expect(cache.size).toBe(TIME_CACHE_LIMITS.ferrets);
    expect(cache.get('f0')).toBeUndefined();
    expect(cache.get('f79')).toBeDefined();
    now += TIME_CACHE_LIMITS.idleMs + 1;
    cache.get('f79');
    cache.set('new', emptyTime());
    expect([cache.size, cache.get('f79') !== undefined, cache.get('f78')]).toEqual([2, true, undefined]);
    // A fold at its limits is bounded by the bytes, whatever the count.
    const full = emptyTime();
    full.spans = Array.from(
      { length: 6_000 },
      (_, n) => ({ kind: 'model', waiting: false, from: n, to: n + 1, tool: 'Bash', target: 'x.ts' }) as never,
    );
    full.closedBeside = Array.from({ length: 1_200 }, () => ({}) as never);
    for (let n = 0; n < 80; n += 1) cache.set(`full${String(n)}`, full);
    expect(cache.bytes).toBeLessThanOrEqual(TIME_CACHE_LIMITS.bytes);
    // …and the estimate is not below what the fold really holds (two bytes a character, as a string).
    expect(estimatedTimeBytes(full)).toBeGreaterThan(2 * JSON.stringify(full.spans).length);
  });

  test('the cache estimate grows with the cells of the exact sum, at least 600 bytes a cell', () => {
    const none = emptyTime();
    const many = emptyTime();
    for (let n = 0; n < 100; n += 1)
      many.breakdown.set(`k${String(n)}`, {
        kind: 'command',
        waiting: false,
        tool: 'Edit',
        target: `f${String(n)}`,
        ms: 1,
        count: 1,
      });
    expect(estimatedTimeBytes(many) - estimatedTimeBytes(none)).toBeGreaterThanOrEqual(100 * 600);
  });

  test('folds nothing it was not given', () => {
    const state = emptyTime();
    foldTime(state, []);
    expect(state.startedAt).toBeUndefined();
  });
});

describe('an answer at the edges of what one read may do', () => {
  type Ask = { from?: number; validateOnly?: boolean };
  const pageOf = (over: {
    from: number;
    end: number;
    size: number;
    spendFromOffset?: number;
    events?: readonly ContextEvent[];
  }) => ({ v: 1, spendFromOffset: 0, file: 'file-1', checkpoint: 'c', events: [], ...over }) as ContextEventPage;
  const over = (
    events: (
      ferret: string,
      options?: Ask,
    ) => Promise<ReturnType<typeof ok<ContextEventPage>> | ReturnType<typeof err<{ code: string; message: string }>>>,
    get: () => Promise<FerretSummary | undefined> = async () => summary('stopped'),
    cache = new TimeFoldCache(),
  ) =>
    new TimeAnalyzer({
      events: events as never,
      costs: {
        read: async () => {
          throw new Error('no cost');
        },
      },
      cache,
      get,
      rates: async () => CATALOG,
      nowMs: () => T0 + 10_000_000,
      yieldToLoop: async () => undefined,
    });
  const first = new Scenario().person(0).reply(2).events;
  const whole = new Scenario().person(0).reply(2).person(50).events;

  test('starts over from the top when the transcript file was replaced under its offsets, once', async () => {
    const asked: number[] = [];
    const analyzer = over(async (_ferret, options = {}) => {
      asked.push(options.from ?? 0);
      if (asked.length === 1) return ok(pageOf({ from: 0, end: 100, size: 200, events: first }));
      if (asked.length === 2) return err({ code: 'log_cursor_stale', message: 'replaced' });
      return ok(pageOf({ from: 0, end: 200, size: 200, events: whole }));
    });
    const answer = await analyzer.analyze(lead, {});
    expect(asked).toEqual([0, 100, 0]);
    expect(answer.wallMs).toBe(50_000);
    expect(answer.cut).not.toContain('time');
  });

  test('starts over when the transcript is no longer the same owner’s, instead of adding one ferret’s time to another’s', async () => {
    const asked: number[] = [];
    let owner = 0;
    const cache = new TimeFoldCache();
    const analyzer = over(
      async (_ferret, options = {}) => {
        const from = options.from ?? 0;
        asked.push(from);
        if (owner === 0) return ok(pageOf({ from: 0, end: 100, size: 100, events: first }));
        return from === 0
          ? ok(pageOf({ from: 0, end: 200, size: 200, spendFromOffset: 5, events: whole }))
          : ok(pageOf({ from, end: from, size: 100, spendFromOffset: 5 }));
      },
      undefined,
      cache,
    );
    await analyzer.analyze(lead, {});
    owner = 1;
    const answer = await analyzer.analyze(lead, {});
    expect(asked).toEqual([0, 100, 0]);
    expect(answer.wallMs).toBe(50_000);
  });

  test('stops at the read limit with a probe, says the time is cut, and keeps what it read for the next request', async () => {
    const cache = new TimeFoldCache();
    const probes: (boolean | undefined)[] = [];
    const analyzer = over(
      async (_ferret, options = {}) => {
        probes.push(options.validateOnly);
        const from = options.from ?? 0;
        return ok(
          from === 0
            ? pageOf({ from: 0, end: CONTEXT_LIMITS.readBytes + 1, size: 3 * CONTEXT_LIMITS.readBytes, events: first })
            : pageOf({ from, end: from, size: 3 * CONTEXT_LIMITS.readBytes }),
        );
      },
      undefined,
      cache,
    );
    const answer = await analyzer.analyze(lead, {});
    expect(probes).toEqual([undefined, true]);
    expect(answer).toMatchObject({ status: 'partial', note: expect.stringContaining('read limit') });
    expect(answer.cut).toContain('time');
    expect(cache.get(lead)?.offset).toBe(CONTEXT_LIMITS.readBytes + 1);
  });

  test('tells a request that comes when the daemon is already reading its limit that it is busy, and frees the place afterwards', async () => {
    let release = (): void => undefined;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const analyzer = over(
      async () => ok(pageOf({ from: 0, end: 100, size: 100, events: first })),
      async () => {
        await held;
        return summary('stopped');
      },
    );
    const running = Array.from({ length: CONTEXT_LIMITS.analyses }, (_, n) =>
      analyzer.analyze(`r${String(n)}` as FerretId, {}),
    );
    await expect(analyzer.analyze('one-too-many' as FerretId, {})).rejects.toMatchObject({
      status: 429,
      code: 'time_busy',
    });
    release();
    await Promise.all(running);
    expect((await analyzer.analyze(lead, {})).status).not.toBe('unreadable');
  });

  test('a ferret that is gone is not found, and what was kept of it is forgotten', async () => {
    const cache = new TimeFoldCache();
    cache.set(lead, emptyTime());
    const analyzer = over(
      async () => ok(pageOf({ from: 0, end: 0, size: 0 })),
      async () => undefined,
      cache,
    );
    await expect(analyzer.analyze(lead, {})).rejects.toMatchObject({ status: 404, code: 'not_found' });
    expect(cache.get(lead)).toBeUndefined();
  });

  test('lists a command left running beside the ferret in its own row, with whether its end was recorded', async () => {
    const events = new Scenario()
      .person(0)
      .call(3, 'bg', 'Bash', { command: 'build' })
      .result(4, 'bg', { background: 'h1' })
      .reply(6)
      .person(90, 'harness', { ended: { task: 'h1', failed: true } })
      .reply(92).events;
    const ended = await rig(events).analyzer.analyze(lead, {});
    expect(ended.beside).toEqual([
      expect.objectContaining({ kind: 'build', endKnown: true, failed: true, from: 3_000, to: 90_000 }),
    ]);
    const open = await rig(events.slice(0, 4)).analyzer.analyze(lead, {});
    expect(open.beside).toEqual([expect.objectContaining({ endKnown: false })]);
    expect(open.besideTotal).toBe(1);
  });
});

describe('the cache and the span folding, on their own', () => {
  test('counts the bytes it holds, and gives them back when a ferret leaves', () => {
    const cache = new TimeFoldCache();
    const fold = emptyTime();
    cache.set('a', fold);
    expect(cache.bytes).toBe(estimatedTimeBytes(fold));
    cache.remove('a');
    expect(cache.bytes).toBe(0);
  });

  test('joins a span narrower than the minimum into its neighbour of the same kind, and keeps what is wide or different', () => {
    const span = (kind: Span['kind'], from: number, to: number): Span => ({ kind, waiting: false, from, to });
    const folded = foldSpans(
      [span('model', 0, 1), span('model', 1, 2), span('build', 2, 500), span('model', 500, 900)],
      10,
      100,
      false,
    );
    expect(folded.map(each => [each.kind, each.from, each.to])).toEqual([
      ['model', 0, 2],
      ['build', 2, 500],
      ['model', 500, 900],
    ]);
  });
});
