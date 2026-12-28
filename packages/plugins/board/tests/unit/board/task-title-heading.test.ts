import { describe, expect, test } from 'bun:test';
import { deriveTaskTitle, headingWords } from '../../../daemon/lib/board/task-title.ts';

/** The rule as it was written before, for short lines: one walk over the line has to say the same. */
const before = (line: string): string | undefined => /^#{1,6}\s+(.+?)\s*#*$/u.exec(line)?.[1];

describe('the heading of a brief', () => {
  test.each([
    ['# Water the garden', 'Water the garden'],
    ['### Water the garden ##', 'Water the garden'],
    ['## Use C#', 'Use C'],
    ['## ###', '#'],
    ['#Water', undefined],
    ['####### Water', undefined],
    ['Water', undefined],
  ])('%s', (line, words) => {
    expect(headingWords(line)).toBe(words);
  });

  test('a brief is named by its first heading, else by its first line that is none', () => {
    expect(deriveTaskTitle('Some words.\n\n## Water the garden ##\n')).toBe('Water the Garden');
    expect(deriveTaskTitle('# Task\n\nWater the garden.\n')).toBe('Water the Garden');
  });

  test('says what the rule before it said, for every short line of its characters', () => {
    const marks = ['a', '#', ' ', '\t', '\u00a0', '\r', '\u2028', '🌱'];
    let lines = [''];
    const differ: string[] = [];
    for (let length = 1; length <= 5; length += 1) {
      lines = lines.flatMap(line => marks.map(mark => line + mark));
      // As the brief is read: each line is trimmed first.
      for (const line of lines.map(each => `##${each}`.trim()))
        if (headingWords(line) !== before(line)) differ.push(JSON.stringify(line));
    }
    expect(differ).toEqual([]);
  });
});
