import { describe, expect, test } from 'bun:test';
import type { ContextEvent } from '@ferretry/plugin-conversation/contract';
import {
  CommandCostSchema,
  type CommandCost,
  type CommandGroup,
  type CommandGroupRow,
} from '../../../contract/index.ts';
import { commandCostOf } from '../../../daemon/lib/context/command-cost.ts';
import { emptyFold, type FerretFold, snapshotFold } from '../../../daemon/lib/context/fold-state.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { call, CATALOG, compaction, message, result, usage } from '../../support/context-fixtures.ts';

const fold = (events: readonly ContextEvent[], into: FerretFold = emptyFold()): FerretFold => {
  foldEvents(into, events, CATALOG);
  return into;
};
const costOf = (events: readonly ContextEvent[], into?: FerretFold): CommandCost =>
  commandCostOf(snapshotFold(fold(events, into)));
const row = (cost: CommandCost, group: CommandGroup): CommandGroupRow => {
  const found = cost.rows.find(candidate => candidate.group === group);
  if (found === undefined) throw new Error(`no ${group} row`);
  return found;
};
/** A shell call as the reader states it: the command word is the only thing about the command that is known. */
const shell = (seconds: number, id: string, command?: string, tool = 'Bash', inputBytes = 80): ContextEvent =>
  ({
    ...call(seconds, id, tool, undefined, inputBytes),
    ...(command === undefined ? {} : { command }),
  }) as ContextEvent;
const ended = (seconds: number, task: string, failed: boolean, queued?: true): ContextEvent => ({
  ...message(seconds, 'user', 40, true),
  ended: { task, failed, ...(queued === undefined ? {} : { queued }) },
});
const finished = (seconds: number, id: string, extra: object): ContextEvent =>
  ({ ...result(seconds, id, 40), ...extra }) as ContextEvent;
const exactly = (cost: CommandCost): number =>
  cost.otherInputUsdMicros + cost.rows.reduce((sum, r) => sum + (r.usdFirst ?? 0) + (r.usdCarried ?? 0), 0);

describe('what output cost, worked by hand', () => {
  /**
   * Prices (USD micros per token): uncached 3, cache read 0.3, 5-minute cache write 3.75. Output bytes / 4 = tokens.
   * Tokens in the context: a 100-token message, 20-token call inputs, a test run's result 1000, a file read's result 500.
   *
   *  A  input 200 + write 1800, no cache read: billed 2000, U = 2000, in = 200*3 + 1800*3.75 = 7350, so every uncached token pays
   *     7350 / 2000 = 3.675. Added since the start N = 100 + 20 + 1000 + 20 + 500 = 1640 <= U: new tokens pay 3.675.
   *       test  first = 1000 * 3.675 = 3675        read  first = 500 * 3.675 = 1837.5
   *  B  the next test result is 10 (call) + 1990 = 2000 new tokens; cache read 2000, write 2000: billed 4000, U = 2000, N = 2000 = U.
   *     in = 2000 * 0.3 + 2000 * 3.75 = 8100; new tokens pay 7500 / 2000 = 3.75, the 2000 old ones the cache price 600 / 2000 = 0.3.
   *       test  first = 1990 * 3.75 = 7462.5, carried = 1000 * 0.3 = 300     read  carried = 500 * 0.3 = 150
   *     (the rest of B, 8100 - 7912.5 = 187.5, is the 500 old and 10 new tokens that are no command's output)
   *  a compaction empties every group.
   *  C  a cache miss: input 100 + write 1400, no cache read: billed 1500, in = 300 + 5250 = 5550, price 5550 / 1500 = 3.7.
   *     New since the compaction: 10 + 800 = 810 <= U = 1500. test first = 800 * 3.7 = 2960, nothing carried.
   *  Sums: test first 3675 + 7462.5 + 2960 = 14097.5, carried 300; read first 1837.5, carried 150; input 7350 + 8100 + 5550 = 21000;
   *  rows 16385, other 4615. Whole micros by largest remainder: the two .5 tie and the first (test) wins: 14098 and 1837.
   */
  const events: ContextEvent[] = [
    message(0, 'user', 400),
    shell(1, 'c1', 'test'),
    result(4, 'c1', 4_000),
    call(5, 'c2', 'Read', '/w/a.ts', 80),
    result(6, 'c2', 2_000),
    usage(7, { messageId: 'a', input: 200, cacheRead: 0, cacheWrite: 1_800, cacheWrite5m: 1_800 }),
    shell(8, 'c3', 'test', 'Bash', 40),
    result(20, 'c3', 7_960),
    usage(21, { messageId: 'b', input: 0, cacheRead: 2_000, cacheWrite: 2_000, cacheWrite5m: 2_000 }),
    compaction(22, { trigger: 'auto', tokensAfter: 300 }),
    shell(23, 'c4', 'test', 'Bash', 40),
    result(24, 'c4', 3_200),
    usage(25, { messageId: 'c', input: 100, cacheRead: 0, cacheWrite: 1_400, cacheWrite5m: 1_400 }),
  ];
  const cost = costOf(events);

  test('dollars and tokens are the hand-worked ones, and add up to the input exactly', () => {
    expect(CommandCostSchema.parse(cost)).toEqual(cost);
    expect(cost.inputUsdMicros).toBe(21_000);
    expect(cost.otherInputUsdMicros).toBe(4_615);
    expect(cost.rows.map(r => [r.group, r.usdFirst, r.usdCarried, r.outputTokens.tokens])).toEqual([
      ['test', 14_098, 300, 3_790],
      ['read', 1_837, 150, 500],
    ]);
    expect(exactly(cost)).toBe(21_000);
    expect(cost.partial).toBeNull();
  });

  test('runs and time: call to result, the slowest, none failed', () => {
    expect(row(cost, 'test')).toMatchObject({ runs: 3, failed: 0, totalMs: 16_000, slowestMs: 12_000, endUnknown: 0 });
    expect(row(cost, 'read')).toMatchObject({ runs: 1, totalMs: 1_000, slowestMs: 1_000 });
  });

  test('when the new output is bigger than the uncached part, the cache read price pays the rest of it', () => {
    // 1200 old tokens (a first request: a 1000-token message and 200 fixed) then 600 new ones (a result of 2400 bytes). The second
    // request reads 1200 from the cache (0.3 each = 360) and writes 400 (3.75 each = 1500): billed 1600 = what the context holds,
    // U = 400, N = 600 > U, in = 1860. pu = 1500 / 400 = 3.75, pc = 0.3. The new tokens pay (400 * 3.75 + 200 * 0.3) / 600 =
    // 1560 / 600 = 2.6, the old ones 0.3. test first = 600 * 2.6 = 1560. The first request cost 1200 * 3 = 3600: in all 5460.
    const big = costOf([
      message(0, 'user', 4_000),
      usage(1, { messageId: 'a', input: 1_200, cacheRead: 0, cacheWrite: 0 }),
      shell(2, 'c1', 'test', 'Bash', 0),
      result(3, 'c1', 2_400),
      usage(4, { messageId: 'b', input: 0, cacheRead: 1_200, cacheWrite: 400, cacheWrite5m: 400 }),
    ]);
    expect(big.inputUsdMicros).toBe(3_600 + 1_860);
    expect(row(big, 'test')).toMatchObject({ usdFirst: 1_560, usdCarried: 0, outputTokens: { tokens: 600 } });
  });
});

describe('the group of a call', () => {
  const table: [string, string | undefined, CommandGroup][] = [
    ['Bash', 'test', 'test'],
    ['Bash', 'git', 'git'],
    ['Bash', undefined, 'other-command'],
    ['exec_command', 'typecheck', 'typecheck'],
    ['exec', undefined, 'other-command'],
    ['shell', 'read', 'read'],
    ['mcp__srv__fetch', undefined, 'mcp'],
    ['Read', undefined, 'read'],
    ['Edit', undefined, 'tool'],
    ['Skill', undefined, 'tool'],
  ];
  test.each(table)('%s %s is %s', (tool, command, group) => {
    const cost = costOf([{ ...shell(1, 'a', command, tool), tool } as ContextEvent, result(2, 'a', 40)]);
    expect(cost.rows.map(r => [r.group, r.runs])).toEqual([[group, 1]]);
  });
});

describe('time', () => {
  test('a command left running ends at the FIRST report: the queued one, then the message says nothing more', () => {
    const cost = costOf([
      shell(1, 'b', 'build'),
      finished(2, 'b', { background: 'h1' }),
      ended(10, 'h1', false, true),
      ended(12, 'h1', true),
    ]);
    expect(row(cost, 'build')).toMatchObject({ runs: 1, failed: 0, totalMs: 9_000, endUnknown: 0 });
  });

  test('Codex: one run from the first call to the poll that ended it, and the poll is no run', () => {
    const cost = costOf([
      shell(1, 'x', 'build', 'exec_command'),
      finished(2, 'x', { running: 'cell:1' }),
      { ...call(5, 'p', 'write_stdin'), polls: 'cell:1' } as ContextEvent,
      finished(9, 'p', { ended: { failed: true } }),
    ]);
    expect(cost.rows.map(r => [r.group, r.runs])).toEqual([['build', 1]]);
    expect(row(cost, 'build')).toMatchObject({ failed: 1, totalMs: 8_000, endUnknown: 0 });
  });

  test('what a poll returns is the output of the command it polls', () => {
    const cost = costOf([
      message(0, 'user', 40),
      shell(1, 'x', 'build', 'exec_command', 0),
      finished(2, 'x', { running: 'cell:1' }),
      { ...call(5, 'p', 'write_stdin', undefined, 0), polls: 'cell:1' } as ContextEvent,
      { ...result(9, 'p', 4_000), ended: { failed: false } } as ContextEvent,
      usage(10, { messageId: 'a' }),
    ]);
    expect(row(cost, 'build').outputTokens.tokens).toBe(10 + 1_000);
  });

  test('what a poll returns AFTER the command ended is still its output (the usual order of a background test run)', () => {
    const cost = costOf([
      message(0, 'user', 40),
      shell(1, 'b', 'test', 'Bash', 0),
      finished(2, 'b', { background: 'h1' }),
      ended(10, 'h1', false, true),
      { ...call(11, 'p', 'TaskOutput', undefined, 0), polls: 'h1' } as ContextEvent,
      result(12, 'p', 4_000),
      usage(13, { messageId: 'a' }),
    ]);
    // one run, 9 s from the call to the first (queued) end; the poll is no second run and adds no time
    expect(row(cost, 'test')).toMatchObject({ runs: 1, totalMs: 9_000, outputTokens: { tokens: 10 + 1_000 } });
    expect(cost.rows.map(r => r.group)).toEqual(['test']);
  });

  test('an end nobody saw is endUnknown and in no total; a failed result is failed', () => {
    const cost = costOf([
      shell(1, 'lost', 'sleep'),
      shell(2, 'bg', 'sleep'),
      finished(3, 'bg', { background: 'h2' }),
      shell(4, 'bad', 'sleep'),
      { ...result(6, 'bad', 40, true) },
    ]);
    expect(row(cost, 'sleep')).toMatchObject({ runs: 3, failed: 1, totalMs: 2_000, endUnknown: 2 });
  });

  test('a result stamped before its call is a zero, never negative', () => {
    const cost = costOf([shell(9, 'a', 'git'), result(3, 'a', 40)]);
    expect(row(cost, 'git')).toMatchObject({ totalMs: 0, slowestMs: 0, endUnknown: 0 });
  });
});

describe('whose it is', () => {
  test('a call inherited from the conversation a fork came from is no run and its output is nobody’s', () => {
    const forked = emptyFold();
    forked.spendFromOffset = 5_000;
    const cost = costOf(
      [
        message(0, 'user', 40),
        shell(1, 'old', 'test'),
        result(2, 'old', 4_000),
        shell(6, 'mine', 'git', 'Bash', 0),
        result(7, 'mine', 400),
        usage(8, { messageId: 'a' }),
      ],
      forked,
    );
    expect(cost.rows.map(r => [r.group, r.runs, r.outputTokens.tokens])).toEqual([['git', 1, 100]]);
    expect(exactly(cost)).toBe(cost.inputUsdMicros);
  });

  test('a call record written twice is one run', () => {
    const cost = costOf([shell(1, 'a', 'test'), shell(1, 'a', 'test'), result(2, 'a', 40)]);
    expect(row(cost, 'test').runs).toBe(1);
  });
});

describe('requests', () => {
  const body = (extra: object): ContextEvent[] => [
    message(0, 'user', 40),
    shell(1, 'c', 'test', 'Bash', 0),
    result(2, 'c', 2_000),
    usage(3, { messageId: 'm', ...extra }),
  ];

  test('the same request reported again replaces its share: the answer is the one it would be reported once', () => {
    const first = { input: 1_000, cacheRead: 0, cacheWrite: 0 };
    const again = { input: 1_000, cacheRead: 500, cacheWrite: 0, output: 300 };
    const twice = costOf([...body(first), usage(3, { messageId: 'm', ...again })]);
    expect(twice).toEqual(costOf(body(again)));
    expect(row(twice, 'test').runs).toBe(1);
  });

  test('out of order: an earlier request re-reported after a later one never counts twice', () => {
    const events = [
      ...body({ input: 800, cacheRead: 0, cacheWrite: 0 }),
      usage(4, { messageId: 'n', input: 100, cacheRead: 800, cacheWrite: 0 }),
      usage(3, { messageId: 'm', input: 900, cacheRead: 0, cacheWrite: 0 }),
    ];
    const cost = costOf(events);
    expect(exactly(cost)).toBe(cost.inputUsdMicros);
    expect(cost.inputUsdMicros).toBe(900 * 3 + 100 * 3 + 800 * 0.3);
  });

  test('a share no longer remembered stays, and the difference falls to other: the sum still holds', () => {
    const events = [
      ...body({ input: 1_000, cacheRead: 0, cacheWrite: 0 }),
      ...Array.from({ length: 70 }, (_, at) =>
        usage(10 + at, { messageId: `x${String(at)}`, input: 10, cacheRead: 990 }),
      ),
      usage(3, { messageId: 'm', input: 100, cacheRead: 0, cacheWrite: 0 }),
    ];
    const cost = costOf(events);
    expect(exactly(cost)).toBe(cost.inputUsdMicros);
    expect(cost.otherInputUsdMicros).toBeGreaterThanOrEqual(0);
  });

  test('a forgotten share that is dearer than what the request now costs is scaled down, never more than the input', () => {
    const events = [
      ...body({ input: 1_000, cacheRead: 0, cacheWrite: 0 }),
      ...Array.from({ length: 17 }, (_, at) => usage(10 + at, { messageId: `x${String(at)}`, input: 1, cacheRead: 0 })),
      usage(3, { messageId: 'm', input: 10, cacheRead: 0, cacheWrite: 0 }),
    ];
    const cost = costOf(events);
    expect(cost.inputUsdMicros).toBe(10 * 3 + 17 * 3);
    expect(exactly(cost)).toBe(cost.inputUsdMicros);
    expect(cost.otherInputUsdMicros).toBe(0);
  });

  test('a request with no price gives its groups no dollars and says so; the floor is partial', () => {
    const cost = costOf(body({ model: 'mystery-x' }));
    expect(row(cost, 'test')).toMatchObject({ usdFirst: null, usdCarried: null, unpricedRequests: 1 });
    // the reason alone: a pack adds counts up, and a sentence with one ferret's count cannot be added
    expect(row(cost, 'test').why).toBe('no price for mystery-x in the rate catalog at that time');
    expect(cost).toMatchObject({ inputUsdMicros: 0, otherInputUsdMicros: 0 });
    expect(cost.partial).not.toBeNull();
  });

  test('a price on some requests and not on others is a floor, never null', () => {
    const cost = costOf([
      ...body({}),
      shell(4, 'd', 'test', 'Bash', 0),
      result(5, 'd', 400),
      usage(6, { messageId: 'z', model: 'mystery-x' }),
    ]);
    expect(row(cost, 'test').usdFirst).toBeGreaterThan(0);
    expect(row(cost, 'test').unpricedRequests).toBe(1);
  });

  test('a request with no price is said to make the input a floor even before any command ran', () => {
    const cost = costOf([
      message(0, 'user', 40),
      usage(1, { messageId: 'x', model: 'mystery-x', input: 900_000 }),
      usage(2, { messageId: 'y', input: 1_000, cacheRead: 0 }),
    ]);
    expect(cost.rows).toEqual([]);
    expect(cost).toMatchObject({ inputUsdMicros: 3_000, otherInputUsdMicros: 3_000 });
    expect(cost.partial?.why).toContain('no price');
  });
});

describe('bounds', () => {
  test('commands left running, remembered requests and the state they make stay bounded; a forgotten end is unknown and a floor', () => {
    const events: ContextEvent[] = [message(0, 'user', 40)];
    for (let at = 0; at < 100; at += 1) {
      events.push(
        shell(1 + at, `b${String(at)}`, 'build'),
        finished(1 + at, `b${String(at)}`, { background: `h${String(at)}` }),
      );
      events.push(usage(1 + at, { messageId: `m${String(at)}`, input: 10, cacheRead: 100 }));
    }
    const state = fold(events);
    expect(state.commands.open.length).toBe(64);
    expect(state.commands.recent.length).toBe(16);
    expect(state.commands.ended.length).toBe(0);
    const cost = commandCostOf(snapshotFold(state));
    expect(row(cost, 'build')).toMatchObject({ runs: 100, endUnknown: 100 });
    expect(cost.partial?.why).toContain('not followed to their end');
    expect(JSON.stringify(state.commands).length).toBeLessThan(40_000);
  });
});

describe('commands that start several commands, and handles used again', () => {
  const polling = (seconds: number, id: string, handle: string, starts = false): ContextEvent =>
    ({
      ...call(seconds, id, 'exec', undefined, 0),
      polls: handle,
      ...(starts ? { starts: true, command: 'test' } : {}),
    }) as ContextEvent;

  test('one script that left two sessions running is ONE run: it ends with the last, and it failed if any command did', () => {
    const cost = costOf([
      shell(1, 'x', 'test', 'exec'),
      finished(2, 'x', { running: 'session:1', alsoRunning: ['session:2'] }),
      polling(5, 'p1', 'session:1'),
      finished(6, 'p1', { running: 'session:2', exitFailed: true }),
      polling(9, 'p2', 'session:2'),
      finished(12, 'p2', { ended: { failed: false } }),
    ]);
    expect(row(cost, 'test')).toMatchObject({ runs: 1, failed: 1, totalMs: 11_000, endUnknown: 0 });
  });

  test('a poll that still finds its command running only ends itself', () => {
    const cost = costOf([
      shell(1, 'x', 'build', 'exec'),
      finished(2, 'x', { running: 'session:1' }),
      polling(5, 'p1', 'session:1'),
      finished(6, 'p1', { running: 'session:1' }),
    ]);
    expect(row(cost, 'build')).toMatchObject({ runs: 1, totalMs: 0, endUnknown: 1 });
  });

  test('a script that polls AND starts is a poll and a run; the command it started is followed to its own end', () => {
    const cost = costOf([
      shell(1, 'x', 'build', 'exec'),
      finished(2, 'x', { running: 'session:1' }),
      polling(5, 'p', 'session:1', true),
      finished(6, 'p', { running: 'session:9', exitFailed: true }),
      polling(20, 'q', 'session:9'),
      finished(30, 'q', { ended: { failed: false } }),
    ]);
    // the build ended in the poll (its session is gone from the running ones, one exit was non-zero); the test it started ran 5 → 30
    expect(row(cost, 'build')).toMatchObject({ runs: 1, failed: 1, totalMs: 5_000, endUnknown: 0 });
    expect(row(cost, 'test')).toMatchObject({ runs: 1, failed: 0, totalMs: 25_000, endUnknown: 0 });
  });

  test('wait(cell 5) answered with session 9 is the SAME command going on: not a new run, not an end', () => {
    const cost = costOf([
      shell(1, 'x', 'test', 'exec'),
      finished(2, 'x', { running: 'cell:5' }),
      polling(10, 'w', 'cell:5'),
      finished(11, 'w', { running: 'session:9' }),
      polling(20, 'q', 'session:9'),
      finished(41, 'q', { ended: { failed: false } }),
    ]);
    expect(row(cost, 'test')).toMatchObject({ runs: 1, failed: 0, totalMs: 40_000, endUnknown: 0 });
  });

  test('a call that polls two sessions judges each by itself: the run of the one that ended is over, the other goes on', () => {
    const both = { ...polling(10, 'p', 'session:1'), alsoPolls: ['session:2'] } as ContextEvent;
    const cost = costOf([
      shell(1, 'a', 'test', 'exec'),
      finished(2, 'a', { running: 'session:1' }),
      shell(3, 'b', 'build', 'exec'),
      finished(4, 'b', { running: 'session:2' }),
      both,
      // session 1 is gone from the running ones, session 2 still runs
      finished(14, 'p', { running: 'session:2', exitFailed: true }),
    ]);
    expect(row(cost, 'test')).toMatchObject({ runs: 1, failed: 1, totalMs: 13_000, endUnknown: 0 });
    expect(row(cost, 'build')).toMatchObject({ runs: 1, failed: 0, totalMs: 0, endUnknown: 1 });
  });

  test('a poll of a command never seen (it started before this transcript) is nobody’s run and keeps no output', () => {
    const cost = costOf([polling(1, 'p', 'session:77'), finished(2, 'p', { running: 'session:77' })]);
    expect(cost.rows).toEqual([]);
  });

  test('a session that comes back in a call that names no poll is the same command going on: no new run, its output is the old command’s', () => {
    const cost = costOf([
      message(0, 'user', 40),
      shell(1, 'x', 'test', 'exec', 0),
      finished(2, 'x', { running: 'session:4' }),
      // write_stdin with the session in a variable: the call names no poll, the result carries the session again
      shell(10, 'y', 'sleep', 'exec', 0),
      { ...result(11, 'y', 4_000), running: 'session:4' } as ContextEvent,
      polling(20, 'q', 'session:4'),
      finished(30, 'q', { ended: { failed: true } }),
      usage(31, { messageId: 'a' }),
    ]);
    expect(cost.rows.map(r => r.group)).toEqual(['test']);
    expect(row(cost, 'test')).toMatchObject({ runs: 1, failed: 1, totalMs: 29_000, endUnknown: 0 });
    expect(row(cost, 'test').outputTokens.tokens).toBe(10 + 1_000 + 10);
  });

  test('a session that comes back together with a new one: the call stays a run, with the new handle only; a cell number is a new command (E)', () => {
    const cost = costOf([
      shell(1, 'x', 'test', 'exec'),
      finished(2, 'x', { running: 'session:4' }),
      shell(10, 'y', 'build', 'exec'),
      finished(11, 'y', { running: 'session:4', alsoRunning: ['session:5'] }),
      polling(20, 'q', 'session:5'),
      finished(30, 'q', { ended: { failed: false } }),
    ]);
    expect(row(cost, 'build')).toMatchObject({ runs: 1, totalMs: 20_000 });
    expect(row(cost, 'test')).toMatchObject({ runs: 1, endUnknown: 1 });
  });

  test('a result that was cut short is a run whose end is not recorded, never a guess', () => {
    const cost = costOf([shell(1, 'x', 'test', 'exec'), finished(9, 'x', { endUnrecorded: true })]);
    expect(row(cost, 'test')).toMatchObject({ runs: 1, totalMs: 0, endUnknown: 1 });
  });

  test('a handle used again while the old run is still open: the old run ends unknown, the new one takes it', () => {
    const cost = costOf([
      shell(1, 'a', 'sleep', 'exec'),
      finished(2, 'a', { running: 'cell:3' }),
      shell(36_000, 'b', 'test', 'exec'),
      finished(36_001, 'b', { running: 'cell:3' }),
      polling(36_010, 'p', 'cell:3'),
      finished(36_020, 'p', { ended: { failed: true } }),
    ]);
    expect(row(cost, 'sleep')).toMatchObject({ runs: 1, failed: 0, totalMs: 0, endUnknown: 1 });
    expect(row(cost, 'test')).toMatchObject({
      runs: 1,
      failed: 1,
      totalMs: 36_019_000 - 36_000_000 + 1_000,
      endUnknown: 0,
    });
  });

  test('a handle that ended and was used again: a later poll belongs to the NEWEST command', () => {
    const cost = costOf([
      message(0, 'user', 40),
      shell(1, 'a', 'build', 'exec', 0),
      finished(2, 'a', { running: 'cell:9' }),
      polling(3, 'p1', 'cell:9'),
      finished(4, 'p1', { ended: { failed: false } }),
      shell(5, 'b', 'test', 'exec', 0),
      finished(6, 'b', { running: 'cell:9' }),
      polling(7, 'p2', 'cell:9'),
      finished(8, 'p2', { ended: { failed: false } }),
      { ...call(9, 'late', 'write_stdin', undefined, 0), polls: 'cell:9' } as ContextEvent,
      result(10, 'late', 4_000),
      usage(11, { messageId: 'a' }),
    ]);
    expect(row(cost, 'test').outputTokens.tokens).toBe(10 + 10 + 1_000);
    expect(row(cost, 'build').outputTokens.tokens).toBe(10 + 10); // its own result and the poll that saw it end
  });
});

describe('a script that runs no command', () => {
  test('is an other tool, not an other command; a script with a command stays in its group', () => {
    const cost = costOf([
      message(0, 'user', 40),
      { ...shell(1, 'p', undefined, 'exec', 0), noCommand: true } as ContextEvent,
      result(2, 'p', 400),
      shell(3, 'q', undefined, 'exec', 0),
      result(4, 'q', 400),
      usage(5, { messageId: 'a' }),
    ]);
    expect(cost.rows.map(r => [r.group, r.runs])).toEqual(
      expect.arrayContaining([
        ['tool', 1],
        ['other-command', 1],
      ]),
    );
  });
});

describe('calls that only ask a person', () => {
  test('are no command: no run, no time, no row; their answer stays in everything else', () => {
    const cost = costOf([
      message(0, 'user', 40),
      { ...call(1, 'q', 'AskUserQuestion', undefined, 0) } as ContextEvent,
      result(36_001, 'q', 4_000),
      call(36_002, 'p', 'ExitPlanMode', undefined, 0),
      result(72_000, 'p', 400),
      usage(72_001, { messageId: 'a' }),
    ]);
    expect(cost.rows).toEqual([]);
    expect(cost.otherInputUsdMicros).toBe(cost.inputUsdMicros);
  });
});

describe('what cannot be followed', () => {
  test('calls whose results never come fill the pending table: each forgotten one is an unknown end, and the answer is a floor', () => {
    // the first call in the table only polls: it is no run, and being forgotten costs no run its end
    const events: ContextEvent[] = [
      message(0, 'user', 40),
      { ...call(1, 'poll', 'TaskOutput', undefined, 0), polls: 'h1' } as ContextEvent,
    ];
    for (let at = 0; at < 300; at += 1) events.push(shell(1 + at, `c${String(at)}`, 'git', 'Bash', 0));
    const cost = costOf(events);
    expect(row(cost, 'git')).toMatchObject({ runs: 300, endUnknown: 300, totalMs: 0 });
    expect(cost.partial?.why).toContain('not followed to their end');
  });

  test('a call named like an object’s own member cannot be matched to its result: a run, its end unknown', () => {
    const cost = costOf([shell(1, 'constructor', 'git'), result(2, 'constructor', 40)]);
    expect(row(cost, 'git')).toMatchObject({ runs: 1, endUnknown: 1, totalMs: 0 });
  });

  test('a request reported again with a broken record counts for nothing from then on', () => {
    const cost = costOf([
      message(0, 'user', 40),
      shell(1, 'c', 'test', 'Bash', 0),
      result(2, 'c', 2_000),
      usage(3, { messageId: 'm', input: 1_000, cacheRead: 0, cacheWrite: 0 }),
      usage(3, { messageId: 'm', input: undefined }),
    ]);
    expect(cost.inputUsdMicros).toBe(0);
    expect(row(cost, 'test')).toMatchObject({ usdFirst: 0, usdCarried: 0, outputTokens: { tokens: 0 } });
    expect(cost.partial).not.toBeNull();
  });
});

describe('an expired cache', () => {
  /**
   * Prices (micros per token): uncached 3, 5-minute write 3.75. A: input 1200, no cache: in = 3600, price 3, the 1000-token test
   * result pays 3000 (all new). The ferret waits; the cache is gone. B reads nothing from the cache: input 100 + write 1400 =
   * 1500 billed, in = 300 + 5250 = 5550, so every token pays 5550 / 1500 = 3.7, the OLD tokens too. B adds a 200-token test result.
   *   test first   = 3000 + 200 * 3.7 = 3740
   *   test carried = 1000 * 3.7        = 3700   (the old result, paid again in full because the cache had expired)
   *   input        = 3600 + 5550       = 9150;  other = 9150 - 7440 = 1710
   */
  test('the old output pays the full price again: usdCarried is 3700, not the cache price', () => {
    const cost = costOf([
      message(0, 'user', 400),
      shell(1, 'c1', 'test', 'Bash', 0),
      result(2, 'c1', 4_000),
      usage(3, { messageId: 'a', input: 1_200, cacheRead: 0, cacheWrite: 0 }),
      shell(4_000, 'c2', 'test', 'Bash', 0),
      result(4_001, 'c2', 800),
      usage(4_002, { messageId: 'b', input: 100, cacheRead: 0, cacheWrite: 1_400, cacheWrite5m: 1_400 }),
    ]);
    expect(cost.inputUsdMicros).toBe(9_150);
    expect(row(cost, 'test')).toMatchObject({ usdFirst: 3_740, usdCarried: 3_700 });
    expect(cost.otherInputUsdMicros).toBe(1_710);
  });
});

describe('over made-up event orders', () => {
  const seeded = (seed: number): (() => number) => {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      return state / 2 ** 32;
    };
  };
  const storyOf = (seed: number): ContextEvent[] => {
    const next = seeded(seed);
    const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T;
    const events: ContextEvent[] = [message(0, 'user', 400)];
    let clock = 1;
    let ids = 0;
    const open: string[] = [];
    const requests: string[] = [];
    for (let step = 0; step < 40; step += 1) {
      clock += Math.floor(next() * 5) - (next() < 0.1 ? 4 : 0);
      const roll = next();
      if (roll < 0.3) {
        const id = `c${String(ids++)}`;
        open.push(id);
        events.push(
          shell(
            clock,
            id,
            pick(['test', 'git', 'build', undefined, 'read']),
            pick(['Bash', 'exec_command', 'mcp__a__b']),
          ),
        );
      } else if (roll < 0.55 && open.length > 0) {
        const id = open.splice(Math.floor(next() * open.length), 1)[0] as string;
        events.push(
          next() < 0.2
            ? finished(clock, id, { background: `h${id}` })
            : result(clock, id, Math.floor(next() * 40_000), next() < 0.1),
        );
      } else if (roll < 0.62)
        events.push(
          ended(clock, `hc${String(Math.floor(next() * ids))}`, next() < 0.5, next() < 0.3 ? true : undefined),
        );
      else if (roll < 0.66) events.push(compaction(clock, { tokensAfter: Math.floor(next() * 3_000) }));
      else if (roll < 0.72) events.push(message(clock, 'user', Math.floor(next() * 2_000)));
      else {
        const again = requests.length > 0 && next() < 0.2;
        const id = again ? pick(requests) : `m${String(requests.length)}`;
        if (!again) requests.push(id);
        const cacheRead = next() < 0.3 ? 0 : Math.floor(next() * 20_000);
        const write = Math.floor(next() * 5_000);
        events.push(
          usage(clock, {
            messageId: id,
            model: next() < 0.1 ? 'mystery-x' : 'sonnet-x',
            input: Math.floor(next() * 4_000),
            cacheRead,
            cacheWrite: write,
            cacheWrite5m: write,
          }),
        );
      }
    }
    return events;
  };

  test.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])(
    'seed %i: rows + other = input exactly, tokens within billed, same whole or cut anywhere',
    seed => {
      const events = storyOf(seed);
      const whole = fold(events);
      const cost = commandCostOf(snapshotFold(whole));
      expect(CommandCostSchema.parse(cost)).toEqual(cost);
      expect(exactly(cost)).toBe(cost.inputUsdMicros);
      expect(cost.otherInputUsdMicros).toBeGreaterThanOrEqual(0);
      const billed = whole.totals.inCache + whole.totals.inNew;
      expect(cost.rows.reduce((sum, r) => sum + r.outputTokens.tokens, 0)).toBeLessThanOrEqual(billed);
      for (let at = 1; at < events.length; at += 1) {
        const resumed = fold(events.slice(0, at));
        const stored = JSON.parse(JSON.stringify(resumed)) as FerretFold;
        expect(commandCostOf(snapshotFold(fold(events.slice(at), stored)))).toEqual(cost);
      }
    },
  );
});
