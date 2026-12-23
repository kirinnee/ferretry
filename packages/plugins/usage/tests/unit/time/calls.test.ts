import { describe, expect, test } from 'bun:test';
import type { FerretId, FerretSummary } from '@ferretry/core-ferrets/contract';
import type { ContextEvent, ContextEventPage } from '@ferretry/plugin-conversation/contract';
import type { CallMeterApi, CallMeterRow } from '@ferretry/plugin-terminals/contract';
import { err, ok } from '@ferretry/std';
import { TIME_CALLS_LIMITS, TimeCallsSchema } from '../../../contract/index.ts';
import { MemoryFoldCache } from '../../../daemon/lib/context/fold-cache.ts';
import { FoldReads } from '../../../daemon/lib/context/fold-reads.ts';
import { TimeAnalyzer } from '../../../daemon/lib/time/analyzer.ts';
import { TimeFoldCache } from '../../../daemon/lib/time/cache.ts';
import { emptyRuns, callsTotal, heaviestRows, MAX_TOOLS, recordRun, toolRows } from '../../../daemon/lib/time/calls.ts';
import { TimeCallsAnalyzer } from '../../../daemon/lib/time/calls-analyzer.ts';
import { timeCallsHandler } from '../../../daemon/routes/time.ts';
import { CATALOG, T0 } from '../../support/context-fixtures.ts';
import { Scenario } from '../../support/time-fixtures.ts';

/** The reader's file token (22 hex characters); the meter keeps its first 16, the tail's source identity. */
const TOKEN = 'a1b2c3d4e5f60718293a4b';
const IDENTITY = TOKEN.slice(0, 16);

const run = (tool: string, ms: number | undefined, offset = 0) =>
  ({ tool, group: 'tool', from: 0, ms, failed: false, offset, waiting: false }) as const;

function rig(events: ContextEvent[], meter?: () => CallMeterApi | undefined, unreadable = false) {
  const summary = {
    id: 'a',
    name: 'a',
    harness: 'claude-code',
    createdAt: new Date(T0).toISOString(),
    stateAt: new Date(T0).toISOString(),
    state: 'stopped',
  } as FerretSummary;
  const read = async () =>
    unreadable
      ? err({ code: 'not_found', message: 'no transcript' } as never)
      : ok({
          v: 1,
          spendFromOffset: 0,
          file: TOKEN,
          checkpoint: 'c',
          from: 0,
          end: 1,
          size: 1,
          events,
        } as ContextEventPage);
  const clock = { nowMs: () => T0 + 10_000_000, yieldToLoop: async () => undefined };
  const analyzer = new TimeAnalyzer({
    events: read,
    costs: new FoldReads({ events: read, store: new MemoryFoldCache(), ...clock, pageBytes: 1 << 20 }),
    cache: new TimeFoldCache(),
    get: async () => summary,
    rates: async () => CATALOG,
    ...clock,
  });
  return new TimeCallsAnalyzer({
    analyzer,
    get: async () => summary,
    meter: meter ?? (() => undefined),
    nowMs: clock.nowMs,
  });
}

const story = () =>
  new Scenario()
    .person(0)
    .call(1, 'c1', 'Bash', { command: 'test' })
    .result(601, 'c1')
    .call(602, 'c2', 'Bash', { command: 'git' })
    .result(603, 'c2', { isError: true })
    .call(604, 'q', 'AskUserQuestion')
    .result(700, 'q')
    .call(701, 'm', 'mcp__srv__ping')
    .result(703, 'm').events;
const reading = (offset: number, extra: Partial<CallMeterRow>): CallMeterRow =>
  ({
    offset,
    start: 0,
    end: 1,
    cpuMs: null,
    peakBytes: null,
    seenMs: null,
    how: 'none',
    why: null,
    tree: null,
    away: null,
    ...extra,
  }) as CallMeterRow;

describe('the Calls answer', () => {
  test('lists the slowest run first with its group, joins the meter by offset, and never makes a zero', async () => {
    const asked: string[] = [];
    const meter: CallMeterApi = {
      rows: async (ferret, file) => {
        asked.push(`${ferret}:${file}`);
        // the real store compares the identity exactly: a 22-character token finds nothing
        if (file !== IDENTITY) return [];
        return [
          reading(200, {
            how: 'seen',
            cpuMs: 48_000,
            peakBytes: 1_000_000,
            seenMs: 590_000,
            away: true,
            tree: [{ words: ['bash', 'bun'], cpuMs: 40_000, seenMs: 590_000, selfMs: 500_000, peakBytes: 1_000_000 }],
          }),
          reading(400, { why: 'short' }),
        ];
      },
    };
    const answer = await rig(story(), () => meter).analyze('a' as FerretId);
    expect(TimeCallsSchema.parse(answer)).toEqual(answer);
    expect(asked).toEqual([`a:${IDENTITY}`]);
    expect(answer.slowest.map(row => [row.tool, row.group, row.ms, row.failed])).toEqual([
      ['Bash', 'test', 600_000, false],
      ['mcp__srv__ping', 'mcp', 2_000, false],
      ['Bash', 'git', 1_000, true],
    ]);
    expect(answer.slowest[0]?.reading).toEqual({ how: 'seen', cpuMs: 48_000, peakBytes: 1_000_000, why: null });
    expect(answer.slowest[1]?.reading).toBeNull();
    expect(answer.meter).toEqual({ state: 'on' });
    const bash = answer.tools.find(row => row.tool === 'Bash');
    expect(bash).toMatchObject({
      shell: true,
      calls: 2,
      failed: 1,
      slowestMs: 600_000,
      cpuMs: 48_000,
      peakBytes: 1_000_000,
      read: 1,
    });
    expect(answer.tools.find(row => row.tool === 'mcp__srv__ping')).toMatchObject({
      shell: false,
      cpuMs: null,
      peakBytes: null,
      read: 0,
    });
    expect(answer.callsTotal).toBe(3);
    // what ran inside the measured command, by kind; the short one has no tree and is counted as not measured
    expect(answer.tree).toEqual({
      groups: [
        {
          group: 'test',
          runs: 1,
          wallMs: 600_000,
          cpuMs: 48_000,
          away: 1,
          alone: [{ word: 'bun', ms: 500_000 }],
          nodes: [
            { words: ['bash', 'bun'], cpuMs: 40_000, seenMs: 590_000, selfMs: 500_000, peakBytes: 1_000_000, runs: 1 },
          ],
        },
      ],
      unmeasured: 1,
      leftOut: 0,
      noEnd: 0,
    });
  });

  test('a daemon with no meter, or a meter that fails, says so and shows no number', async () => {
    const none = await rig(story()).analyze('a' as FerretId);
    expect(none.meter.state).toBe('off');
    const broken = await rig(story(), () => ({ rows: async () => Promise.reject(new Error('x')) })).analyze(
      'a' as FerretId,
    );
    expect(broken.meter.state).toBe('off');
    // a meter that is down answers [] like one with nothing yet: the page says there are no readings, never a column of blanks
    const silent = await rig(story(), () => ({ rows: async () => [] })).analyze('a' as FerretId);
    expect(silent.meter).toMatchObject({ state: 'off', why: expect.stringContaining('No readings') });
    for (const answer of [none, broken, silent])
      expect(answer.slowest.every(row => row.reading === null) && answer.tools.every(row => row.cpuMs === null)).toBe(
        true,
      );
  });

  test('a ferret whose transcript cannot be read has no calls, says why, and the meter is not asked', async () => {
    let asked = 0;
    const meter: CallMeterApi = {
      rows: async () => {
        asked += 1;
        return [];
      },
    };
    const answer = await rig(story(), () => meter, true).analyze('a' as FerretId);
    expect(TimeCallsSchema.parse(answer)).toEqual(answer);
    expect([answer.status, answer.startedAt, answer.slowest, answer.callsTotal]).toEqual(['unreadable', null, [], 0]);
    expect(answer.note).toContain('no timeline');
    expect(asked).toBe(0);
  });

  test('a caller outside the ferret’s lineage is refused BEFORE the meter is asked', async () => {
    let asked = 0;
    const analyzer = rig(story(), () => ({
      rows: async () => {
        asked += 1;
        return [];
      },
    }));
    const handler = timeCallsHandler(analyzer, { mayTouch: (caller, ferret) => ferret === caller });
    const as = (target: string) =>
      ({ params: new Map([['ferretId', target]]), credential: { tokenClass: 'ferret', ferret: 'b' } }) as never;
    await expect(handler(as('a'))).rejects.toMatchObject({ status: 403 });
    expect(asked).toBe(0);
  });
});

describe('the bounded tables', () => {
  test('the median from fixed buckets is within 10% of the true median, and never above the slowest', () => {
    const runs = emptyRuns();
    const times = Array.from({ length: 999 }, (_, at) => Math.round(50 * 1.013 ** at));
    for (const ms of times) recordRun(runs, run('t', ms));
    const median = [...times].sort((a, b) => a - b)[499] as number;
    const got = toolRows(runs, undefined).rows[0]?.medianMs as number;
    expect(Math.abs(got - median) / median).toBeLessThan(0.1);
    expect(got).toBeLessThanOrEqual(Math.max(...times));
  });

  test('keeps the 50 slowest runs, at most 120 tools, and counts what did not fit', () => {
    const runs = emptyRuns();
    for (let at = 0; at < 200; at += 1) recordRun(runs, run(`t${String(at)}`, at + 1, at));
    expect(runs.slow).toHaveLength(TIME_CALLS_LIMITS.calls);
    expect(runs.slow[0]?.ms).toBe(120);
    expect(runs.tools.size).toBe(MAX_TOOLS);
    expect(runs.other).toBe(80);
  });

  test('a run that only waited is in no list and no table', () => {
    const runs = emptyRuns();
    recordRun(runs, { ...run('Bash', 1_560_000), waiting: true });
    recordRun(runs, run('Bash', 60_000, 1));
    expect(toolRows(runs, undefined).rows[0]).toMatchObject({ calls: 1, totalMs: 60_000, slowestMs: 60_000 });
    expect(runs.slow.map(run => run.ms)).toEqual([60_000]);
    expect(callsTotal(runs)).toBe(1);
    expect(runs.waited).toBe(1);
  });

  test('a tool named like an inherited property is a tool like any other, and the prototype stays clean', () => {
    const runs = emptyRuns();
    for (const tool of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) recordRun(runs, run(tool, 5_000));
    expect(
      toolRows(runs, undefined)
        .rows.map(row => row.tool)
        .sort(),
    ).toEqual(['__proto__', 'constructor', 'hasOwnProperty', 'toString']);
    expect(Object.keys(Object.prototype)).toEqual([]);
  });

  test('a run whose end nobody recorded is counted and never timed', () => {
    const runs = emptyRuns();
    recordRun(runs, run('t', undefined));
    expect(toolRows(runs, undefined).rows[0]).toMatchObject({
      calls: 1,
      endUnknown: 1,
      medianMs: null,
      slowestMs: null,
    });
    expect(runs.slow).toHaveLength(0);
  });
});

describe('heaviest, waiting and what was left out', () => {
  const shell = (offset: number, ms: number, extra: object = {}) =>
    ({ tool: 'Bash', group: 'build', from: offset, ms, failed: false, offset, waiting: false, ...extra }) as const;
  const seen = (offset: number, cpuMs: number, peakBytes: number) =>
    [
      offset,
      { offset, start: 0, end: 1, seenMs: 1, how: 'seen', cpuMs, peakBytes, why: null, tree: [], away: false },
    ] as const;

  test('a short heavy run is not lost behind 60 longer runs that have no number', () => {
    const runs = emptyRuns();
    for (let at = 0; at < 60; at += 1) recordRun(runs, shell(at, 600_000 + at));
    recordRun(runs, shell(900, 15_000));
    recordRun(runs, shell(901, 12_000));
    const readings = new Map([seen(900, 100_000, 1_000), seen(901, 50, 9_000_000)]);
    const heaviest = heaviestRows(runs, 0, readings);
    expect(heaviest.map(row => row.offset)).toEqual([900, 901]);
    expect(runs.slow.map(run => run.offset)).not.toContain(900);
  });

  test('25 by CPU and 25 by memory, no run twice, and a run without a number never listed', () => {
    const runs = emptyRuns();
    for (let at = 0; at < 100; at += 1) recordRun(runs, shell(at, 20_000 + at));
    const readings = new Map<number, CallMeterRow>([
      ...Array.from({ length: 99 }, (_, at) => seen(at, at, 99 - at)),
      [
        99,
        {
          offset: 99,
          start: 0,
          end: 1,
          seenMs: null,
          how: 'shared',
          cpuMs: null,
          peakBytes: null,
          why: 'other',
          tree: null,
          away: null,
        },
      ],
    ]);
    const heaviest = heaviestRows(runs, 0, readings);
    expect(heaviest).toHaveLength(50);
    expect(new Set(heaviest.map(row => row.offset)).size).toBe(50);
    expect(heaviest.some(row => row.offset === 99)).toBe(false);
    expect(heaviest[0]?.offset).toBe(98);
  });

  test('the kept shell runs are the 1,000 longest, and a tool says how many of its runs are left out', () => {
    const runs = emptyRuns();
    for (let at = 0; at < 2_500; at += 1) recordRun(runs, shell(at, at + 1));
    const shortest = Math.min(...runs.long.map(run => run.ms));
    expect(runs.long.length).toBeLessThan(2_000);
    expect(runs.long.filter(run => run.ms > 1_500)).toHaveLength(1_000);
    expect(shortest).toBeGreaterThan(0);
    const row = toolRows(runs, undefined).rows[0];
    expect(row?.runsLeftOut).toBe(2_500 - runs.long.length);
  });
});
