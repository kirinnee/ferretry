import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import type { SqliteHandle } from '@ferretry/kernel/contract';
import { parseResident, parseStat } from '../../../../daemon/lib/call-meter/proc.ts';
import { RowsStore } from '../../../../daemon/lib/call-meter/rows-store.ts';

export const sqlite = (): SqliteHandle => {
  const db = new Database(':memory:');
  return {
    query: <R>(sql: string, params: readonly unknown[] = []) => db.query(sql).all(...(params as never[])) as R[],
    run: (sql, params = []) => ({ changes: db.query(sql).run(...(params as never[])).changes }),
    transaction: fn => db.transaction(fn)(),
    close: () => db.close(),
  };
};

const row = (i: number, ferret: string, start: number) => ({
  ferret,
  file: 'x',
  offset: i,
  start,
  end: null,
  cpuMs: 1,
  peakBytes: 1,
  seenMs: 1,
  how: 'seen' as const,
  why: null,
});

describe('what the meter keeps', () => {
  it('keeps one row for a call heard twice, 30 days, and a bounded count, oldest first, five rows a step', () => {
    const store = new RowsStore(sqlite(), { days: 30, rows: 12, step: 5 });
    const day = 86_400_000;
    store.write([row(1, 'twice', 1), row(1, 'twice', 2)]); // a tail that started over: the first row stays
    expect(store.rows('twice', 'x').map(r => r.start)).toEqual([1]);
    store.write(Array.from({ length: 12 }, (_, i) => row(i, 'old', 1_000 + i)));
    store.write(Array.from({ length: 12 }, (_, i) => row(i, 'new', 40 * day + i)));
    let steps = 0;
    while (store.trim(40 * day + 1_000)) steps++;
    expect(steps).toBeGreaterThan(0);
    expect(store.rows('old', 'x')).toEqual([]); // past 30 days: gone, five at a time
    expect(store.rows('new', 'x')).toHaveLength(12);
    store.write(Array.from({ length: 10 }, (_, i) => row(100 + i, 'new', 40 * day + 100 + i)));
    while (store.trim(40 * day + 1_000)) steps++;
    expect(store.rows('new', 'x').length).toBeLessThanOrEqual(12); // the oldest go first
    expect(store.rows('new', 'x').at(-1)?.offset).toBe(109);
    while (store.removeFerret('new')) steps++;
    expect(store.rows('new', 'x')).toEqual([]);
    expect(store.write([])).toBe(true);
  });

  it('reads /proc text as numbers and refuses what is not', () => {
    const f = ['S', 3, 4, 5, ...Array(7).fill(0), 7, 8, 9, 10, ...Array(4).fill(0), 99];
    expect(parseStat(`1 (a name) ${f.join(' ')}`)).toEqual({ ppid: 3, sid: 5, cpu: 15, kids: 19, start: 99 });
    expect(parseStat('no parenthesis')).toBeUndefined();
    expect(parseStat('1 (x) S nope')).toBeUndefined();
    expect(parseResident('100 50 30 0')).toBe(50);
    expect(parseResident('100 nope')).toBeUndefined();
  });
});
