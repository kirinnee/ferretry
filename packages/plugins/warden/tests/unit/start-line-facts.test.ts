import { describe, expect, test } from 'bun:test';
import { inLine, mostMemory } from '../../daemon/lib/start-line-facts.ts';

const LINE = 'waits for memory, 2 ahead of it, starts by itself';

describe('who waits in the line of starts', () => {
  test('is every ferret that starts with the words of the line, and no other', () => {
    const all = [
      { id: 'a', state: 'starting', waiting: { condition: LINE } },
      { id: 'b', state: 'starting' },
      { id: 'c', state: 'idle', waiting: { condition: 'a green build' } },
      { id: 'd', state: 'stopped', waiting: { condition: LINE } },
    ];
    expect(inLine(all).map(({ id }) => id)).toEqual(['a']);
  });
});

describe('who uses the most memory', () => {
  const all = [
    { id: 'a', state: 'working', name: 'nova' },
    { id: 'b', state: 'idle', name: 'mara' },
    { id: 'c', state: 'idle' },
  ];
  test('is named by its name; one that could not be read counts for nothing', () => {
    const rows = [
      { ferret: 'a', bytes: 5 },
      { ferret: 'b', bytes: 9 },
      { ferret: 'x', bytes: null },
    ];
    expect(mostMemory(all, rows)).toEqual({ name: 'Mara', bytes: 9 });
  });

  test('is nobody when nothing was read, or when the one that does has no name to say', () => {
    expect(mostMemory(all, [])).toBeUndefined();
    expect(mostMemory(all, [{ ferret: 'c', bytes: 9 }])).toBeUndefined();
    expect(mostMemory(all, [{ ferret: 'gone', bytes: 9 }])).toBeUndefined();
  });
});
