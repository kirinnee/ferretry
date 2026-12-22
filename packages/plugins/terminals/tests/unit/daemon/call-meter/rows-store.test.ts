import { Database } from 'bun:sqlite';
import { describe, expect, it } from 'bun:test';
import type { SqliteHandle } from '@ferretry/kernel/contract';
import { parseResident, parseStat } from '../../../../daemon/lib/call-meter/proc.ts';
import { decodeTree, encodeTree, RowsStore } from '../../../../daemon/lib/call-meter/rows-store.ts';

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
  tree: null,
  away: null,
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

  it('keeps the rows under a limit of bytes as well: the oldest go first, a step at a time', () => {
    const store = new RowsStore(sqlite(), { days: 30, rows: 1_000_000, step: 50, bytes: 150_000 });
    const tree = Array.from({ length: 10 }, (_, i) => ({
      words: ['direnv', 'bash', 'bun'] as const,
      cpuMs: 1_000 + i,
      seenMs: 2_000,
      selfMs: 1_000,
      peakBytes: 5_000_000,
    }));
    store.write(Array.from({ length: 1_000 }, (_, i) => ({ ...row(i, 'f', 1_000 + i), tree, away: false })));
    expect(store.usedBytes()).toBeGreaterThan(150_000);
    let steps = 0;
    while (store.trim(2_000)) steps++;
    expect(steps).toBeGreaterThan(0);
    expect(store.usedBytes()).toBeLessThanOrEqual(150_000);
    const left = store.rows('f', 'x');
    expect(left.length).toBeGreaterThan(0);
    expect(left.length).toBeLessThan(1_000);
    expect(left.at(-1)?.offset).toBe(999); // the newest stay
    expect(left[0]?.offset).toBeGreaterThan(0); // the oldest went
    expect(store.trim(2_000)).toBe(false); // under the limit: nothing more to do
  });

  it('keeps the tree and the away mark with a row, and null for a row that was not measured', () => {
    const store = new RowsStore(sqlite());
    const tree = [
      { words: ['direnv', 'bash', 'bun'] as const, cpuMs: 1_200, seenMs: 3_400, selfMs: 3_000, peakBytes: 50_000 },
      { words: ['nix'] as const, cpuMs: 30, seenMs: 0, selfMs: 0, peakBytes: null },
    ];
    store.write([
      { ...row(1, 'f', 1), tree, away: true },
      { ...row(2, 'f', 2), tree: [], away: false },
      row(3, 'f', 3),
    ]);
    expect(store.rows('f', 'x').map(r => [r.tree, r.away])).toEqual([
      [tree, true],
      [[], false],
      [null, null],
    ]);
  });

  it('writes a tree as closed words and numbers and reads a damaged or foreign one as little as it can', () => {
    expect(encodeTree([{ words: ['bash', 'bun'], cpuMs: 5, seenMs: 6, selfMs: 4, peakBytes: null }])).toBe(
      'bash>bun,5,6,4,-',
    );
    expect(decodeTree('bash>bun,5,6,4,-;evil-tool>bun,1,2,1,3')).toEqual([
      { words: ['bash', 'bun'], cpuMs: 5, seenMs: 6, selfMs: 4, peakBytes: null },
      { words: ['other', 'bun'], cpuMs: 1, seenMs: 2, selfMs: 1, peakBytes: 3 }, // a word not on the list is `other`, never what it was
    ]);
    expect(decodeTree('')).toEqual([]);
    expect(decodeTree('bash,x,1,1,-;bash,1,2,1,z;,1,2,1,3;bash,1,2;bash,1,2,y,3')).toEqual([]);
  });

  it('reads /proc text as numbers and refuses what is not', () => {
    const f = ['S', 3, 4, 5, ...Array(7).fill(0), 7, 8, 9, 10, ...Array(4).fill(0), 99];
    expect(parseStat(`1 (a name) ${f.join(' ')}`)).toEqual({
      ppid: 3,
      sid: 5,
      cpu: 15,
      kids: 19,
      start: 99,
      word: 'other',
    });
    expect(parseStat('no parenthesis')).toBeUndefined();
    expect(parseStat('1 (x) S nope')).toBeUndefined();
    expect(parseResident('100 50 30 0')).toBe(50);
    expect(parseResident('100 nope')).toBeUndefined();
  });
});
