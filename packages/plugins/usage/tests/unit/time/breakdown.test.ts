import { describe, expect, test } from 'bun:test';
import { type Breakdown, BREAKDOWN_LIMITS, addStretch, breakdownRows } from '../../../daemon/lib/time/breakdown.ts';
import { emptyTime, finishedTime, foldTime } from '../../../daemon/lib/time/fold.ts';
import { T0 } from '../../support/context-fixtures.ts';
import { Scenario } from '../../support/time-fixtures.ts';

const stretch = (from: number, to: number, extra: object = {}) =>
  ({ kind: 'command', waiting: false, from, to, ...extra }) as Parameters<typeof addStretch>[1];
const sum = (rows: readonly { ms: number }[]): number => rows.reduce((total, row) => total + row.ms, 0);

describe('the exact sum by what the ferret did', () => {
  test('time and count add up per (kind, waiting, command, tool, target); a continued stretch adds time, not a count', () => {
    const map: Breakdown = new Map();
    addStretch(map, stretch(0, 10, { tool: 'Bash', target: 'bun', command: 'test' }), false);
    addStretch(map, stretch(10, 15, { tool: 'Bash', target: 'bun', command: 'test' }), true);
    addStretch(map, stretch(15, 20, { tool: 'Bash', target: 'gh' }), false);
    addStretch(map, stretch(20, 20, { tool: 'Bash', target: 'gh' }), false);
    expect(breakdownRows(map)).toEqual([
      { kind: 'command', waiting: false, command: 'test', tool: 'Bash', target: 'bun', ms: 15, count: 1 },
      { kind: 'command', waiting: false, tool: 'Bash', target: 'gh', ms: 5, count: 1 },
    ]);
  });

  test('past the limit the smallest names are poured into one "other" per kind, exact in time and count', () => {
    const map: Breakdown = new Map();
    let at = 0;
    const add = (kind: 'command' | 'build', waiting: boolean, target: string, ms: number): void => {
      addStretch(map, stretch(at, at + ms, { kind, waiting, tool: 'Edit', target }), false);
      at += ms;
    };
    for (let n = 0; n < 500; n += 1) add('command', false, `f${String(n)}`, n + 1);
    for (let n = 0; n < 450; n += 1) add('build', true, `b${String(n)}`, 1);
    addStretch(map, { kind: 'model', waiting: false, from: at, to: at + 7 }, false);
    expect(map.size).toBeLessThanOrEqual(BREAKDOWN_LIMITS.pruneAt + 40);
    const rows = breakdownRows(map);
    expect(rows.length).toBeLessThanOrEqual(236);
    expect(rows.filter(row => row.other === true && row.tool === undefined && row.target === undefined)).toHaveLength(
      2,
    );
    expect(rows.filter(row => row.tool !== undefined)).toHaveLength(BREAKDOWN_LIMITS.named);
    // nothing is lost: time and count are exactly what went in
    expect(sum(rows)).toBe(at + 7 - 0);
    expect(rows.reduce((total, row) => total + row.count, 0)).toBe(951);
    // the biggest names survive, the small ones are in "other"
    expect(rows.some(row => row.target === 'f499')).toBe(true);
    expect(rows.some(row => row.target === 'f0')).toBe(false);
    const other = rows.find(row => row.other === true && row.kind === 'command');
    expect(other).toEqual({
      kind: 'command',
      waiting: false,
      other: true,
      ms: expect.any(Number),
      count: expect.any(Number),
    });
    // a model request has no tool or target, so it is never poured
    expect(rows.find(row => row.kind === 'model')).toEqual({ kind: 'model', waiting: false, ms: 7, count: 1 });
  });

  test('a name that is only being written is never poured the moment it appears: its pieces land in one cell, with a count', () => {
    const map: Breakdown = new Map();
    // 400 names fill the fold to the point where the next new name triggers a prune
    for (let n = 0; n < BREAKDOWN_LIMITS.pruneAt; n += 1)
      addStretch(map, stretch(0, 1_000, { tool: 'Edit', target: `big${String(n)}` }), false);
    // a call is written in pieces (calls side by side): its first piece is tiny, the pieces after it are long and `continued`
    addStretch(map, stretch(0, 1, { tool: 'Bash', target: 'cargo', command: 'test' }), false);
    addStretch(map, stretch(1, 3_600_000, { tool: 'Bash', target: 'cargo', command: 'test' }), true);
    const rows = breakdownRows(map);
    const cargo = rows.find(row => row.target === 'cargo');
    expect(cargo).toMatchObject({ ms: 3_600_000, count: 1 });
    // no cell holds time and says it was never one stretch
    expect(rows.filter(row => row.ms > 0 && row.count === 0)).toEqual([]);
    // still exact: the time and the count that went in are the time and the count that come out
    expect(sum(rows)).toBe(BREAKDOWN_LIMITS.pruneAt * 1_000 + 3_600_000);
    expect(rows.reduce((total, row) => total + row.count, 0)).toBe(BREAKDOWN_LIMITS.pruneAt + 1);
  });

  test('reading the rows never changes the fold, and a tie comes out in a fixed order', () => {
    const map: Breakdown = new Map();
    for (let n = 0; n < 450; n += 1) addStretch(map, stretch(0, 1, { tool: 'Edit', target: `t${String(n)}` }), false);
    const before = map.size;
    breakdownRows(map);
    expect(map.size).toBe(before);
    const tie: Breakdown = new Map();
    addStretch(tie, stretch(0, 5, { tool: 'B', target: 'x' }), false);
    addStretch(tie, stretch(0, 5, { tool: 'A', target: 'y' }), false);
    addStretch(tie, stretch(0, 5, { tool: 'A', target: 'x', command: 'git' }), false);
    addStretch(tie, stretch(0, 5, { tool: 'A', target: 'x' }), false);
    expect(breakdownRows(tie).map(row => `${row.tool ?? ''}${row.target ?? ''}${row.command ?? ''}`)).toEqual([
      'Ax',
      'Axgit',
      'Ay',
      'Bx',
    ]);
  });

  test('a real fold: the cells add up to the totals and to the wall, a running call included', () => {
    const state = emptyTime();
    foldTime(
      state,
      new Scenario()
        .person(0)
        .reply(2)
        .call(3, 'a', 'Bash', { command: 'test', target: 'bun' })
        .result(10, 'a')
        .call(11, 'b', 'Bash', { command: 'ci', target: 'gh' })
        .result(40, 'b')
        .reply(42)
        .call(43, 'c', 'Read', { target: 'a.ts' }).events,
    );
    const done = finishedTime(state, undefined, true);
    const rows = breakdownRows(done.breakdown);
    expect(sum(rows)).toBe(Object.values(done.totals).reduce((total, ms) => total + ms, 0));
    expect(rows.find(row => row.target === 'bun')).toMatchObject({
      kind: 'build',
      command: 'test',
      ms: 7_000,
      count: 1,
    });
    expect(rows.find(row => row.target === 'gh')).toMatchObject({ kind: 'ci', waiting: true, ms: 29_000 });
    // the original fold is untouched by finishing
    expect(sum(breakdownRows(state.breakdown))).toBeLessThanOrEqual(sum(rows));
  });

  test('a running call is in the sum: the time since the last event, up to now, lands in its own cell', () => {
    const state = emptyTime();
    foldTime(state, new Scenario().person(0).reply(2).call(3, 'a', 'Read', { target: 'a.ts' }).events);
    const now = T0 + 503_000;
    const running = finishedTime(state, now, true);
    const rows = breakdownRows(running.breakdown);
    const wall = (running.clock ?? 0) - (running.startedAt ?? 0);
    expect(wall).toBe(503_000);
    expect(sum(rows)).toBe(wall);
    expect(sum(rows)).toBe(Object.values(running.totals).reduce((total, ms) => total + ms, 0));
    expect(rows.find(row => row.target === 'a.ts')).toMatchObject({ ms: 500_000, count: 1 });
    // without a now there is nothing running beyond the last event
    expect(sum(breakdownRows(finishedTime(state, undefined, true).breakdown))).toBe(3_000);
  });
});
