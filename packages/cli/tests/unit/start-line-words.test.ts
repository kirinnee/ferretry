import { describe, expect, test } from 'bun:test';
import { StartLineRowsSchema, startLineWords } from '../../src/lib/commands/start-line-words.ts';

const since = (minute: number): string => `2026-12-22T10:0${String(minute)}:00.000Z`;

describe('the start line of fy daemon status', () => {
  test('says nothing when nobody waits, and ignores a ferret that is only starting or only declared a wait', () => {
    expect(startLineWords([])).toEqual([]);
    expect(
      startLineWords([{ state: 'starting' }, { state: 'working', waiting: { since: since(0), condition: 'CI' } }]),
    ).toEqual([]);
  });

  test('counts the ferrets in line and names what the oldest waits for', () => {
    const rows = StartLineRowsSchema.parse([
      {
        state: 'starting',
        waiting: { since: since(2), condition: 'waits for disk space, 1 ahead of it, starts by itself' },
      },
      { state: 'starting', waiting: { since: since(1), condition: 'waits for memory, it is next, starts by itself' } },
      { state: 'working' },
    ]);
    expect(startLineWords(rows)).toEqual([
      'start line 2 waiting for the machine to have room (the first: waits for memory)',
    ]);
  });
});
