import { describe, expect, it } from 'bun:test';
import { headingLine, specFirstSectionWords } from '../../../contract/index.ts';

/** The rule as it was written before, for short lines: the one pass has to say the same. */
const before = (line: string): string | null => {
  const heading = /^ {0,3}##[ \t]+(.+?)[ \t]*$/.exec(line)?.[1];
  return heading === undefined ? null : heading.replace(/[ \t]+#+$/, '').trim();
};

describe('one line read as a heading', () => {
  it.each([
    ['# Rain', 1, 'Rain'],
    ['   ###### Rain  ', 6, 'Rain'],
    ['##\tRain ##', 2, 'Rain'],
    ['## Use C#', 2, 'Use C#'],
    ['## a # b #', 2, 'a # b'],
    ['## a ## ##', 2, 'a ##'],
    ['## ###', 2, '###'],
  ])('%s', (line, level, words) => {
    expect(headingLine(line)).toEqual({ level, words });
  });

  it.each(['Rain', '#Rain', '    # Rain', '####### Rain', '##', '## ', ''])('is none: “%s”', line => {
    expect(headingLine(line)).toBeNull();
  });

  it('says what the rule before it said, for every short line of its characters', () => {
    const marks = ['a', '#', ' ', '\t', '\u00a0', '\r'];
    let lines = [''];
    const differ: string[] = [];
    for (let length = 1; length <= 6; length += 1) {
      lines = lines.flatMap(line => marks.map(mark => line + mark));
      for (const line of lines) {
        const now = headingLine(`##${line}`);
        if ((now?.level === 2 ? now.words : null) !== before(`##${line}`)) differ.push(JSON.stringify(line));
      }
    }
    expect(differ).toEqual([]);
  });

  it('a very long line is read in one pass, in the scan of a whole spec too', () => {
    const space = ' '.repeat(200_000);
    const started = performance.now();
    for (const line of [`## a${space}b`, `## a${space}#x`, `##${space}x`, `## a${' #'.repeat(100_000)}x`]) {
      expect(headingLine(line)?.level).toBe(2);
      expect(specFirstSectionWords(`${line}\nwords\n`)).toContain('words');
    }
    // With the square of the line each of them took minutes.
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});
