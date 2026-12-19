import { describe, expect, test } from 'bun:test';
import { MAX_ROW_AGE_MS, MAX_ROWS, parseMemo, VerifiedMemo } from '../../../daemon/lib/native/memo.ts';

const SHA = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
describe('the verified memo', () => {
  test('a recorded proof is believed for that identity and that pin only', () => {
    const memo = new VerifiedMemo([], () => 1000);
    const identity = '7:100:5:1:9'; // inode, size, mtime, device, ctime as the state port reports them
    memo.record('speech/encoder', identity, SHA);
    expect(memo.has('speech/encoder', identity, SHA)).toBe(true);
    // A file that was written, replaced or touched has another identity (each field of it counts).
    for (const moved of ['8:100:5:1:9', '7:101:5:1:9', '7:100:6:1:9', '7:100:5:2:9', '7:100:5:1:10'])
      expect(memo.has('speech/encoder', moved, SHA)).toBe(false);
    // A pin that moved is a miss, and another file's name is not this one's.
    expect(memo.has('speech/encoder', identity, OTHER)).toBe(false);
    expect(memo.has('speech/decoder', identity, SHA)).toBe(false);
  });

  test('a proof older than a week, or from the future, is not believed', () => {
    let now = 1000;
    const memo = new VerifiedMemo([], () => now);
    memo.record('a', 'i', SHA);
    now = 1000 + MAX_ROW_AGE_MS;
    expect(memo.has('a', 'i', SHA)).toBe(true);
    now += 1;
    expect(memo.has('a', 'i', SHA)).toBe(false);
    now = 10;
    expect(memo.has('a', 'i', SHA)).toBe(false);
  });

  test('one row per file, bounded, the oldest going first', () => {
    const memo = new VerifiedMemo([], () => 5);
    memo.record('a', 'one', SHA);
    memo.record('a', 'two', SHA);
    expect(memo.snapshot().rows).toHaveLength(1);
    expect(memo.has('a', 'one', SHA)).toBe(false);
    for (let n = 0; n < MAX_ROWS + 10; n += 1) memo.record(`f${n}`, 'i', SHA);
    const rows = memo.snapshot().rows;
    expect(rows).toHaveLength(MAX_ROWS);
    expect(rows.some(row => row.name === 'a')).toBe(false);
    expect(rows.at(-1)?.name).toBe(`f${MAX_ROWS + 9}`);
  });

  test('dirty says whether there is something to save, and forgetting a file drops its row', () => {
    const memo = new VerifiedMemo([], () => 5);
    expect(memo.dirty).toBe(false);
    memo.record('a', 'i', SHA);
    expect(memo.dirty).toBe(true);
    memo.snapshot();
    expect(memo.dirty).toBe(false);
    memo.forget('missing');
    expect(memo.dirty).toBe(false);
    memo.forget('a');
    expect(memo.dirty).toBe(true);
    expect(memo.has('a', 'i', SHA)).toBe(false);
  });

  test('a damaged or foreign document reads as an empty memo, and a bad row is dropped alone', () => {
    for (const document of [undefined, null, 'x', 7, {}, { rows: 'no' }, { rows: [{ name: 1 }] }])
      expect(parseMemo(document)).toEqual([]);
    const good = { name: 'a', identity: 'i', sha256: SHA, provedAt: 1 };
    expect(
      parseMemo({
        rows: [
          good,
          { ...good, name: 'b', sha256: 'short' },
          { ...good, name: 'c', extra: true },
          { ...good, name: 'a', provedAt: 2 },
          { ...good, name: 'd', provedAt: -1 },
        ],
      }),
    ).toEqual([good]);
  });
});
