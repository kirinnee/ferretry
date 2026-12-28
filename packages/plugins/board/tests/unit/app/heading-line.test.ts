/** One line read as a heading, by the daemon's rule. */
import { describe, expect, it } from 'bun:test';
import { headingLine } from '../../../app/lib/heading-line.ts';

describe('headingLine', () => {
  it.each([
    ['# Rain', 1, 'Rain'],
    ['   ###### Rain  ', 6, 'Rain'],
    ['##\tRain ##', 2, 'Rain'],
    ['## Use C#', 2, 'Use C#'],
    ['## a # b #', 2, 'a # b'],
    ['## ###', 2, '###'],
  ])('%s', (line, level, words) => {
    expect(headingLine(line)).toEqual({ level, words });
  });

  it.each(['Rain', '#Rain', '    # Rain', '####### Rain', '##', '## ', ''])('is none: “%s”', line => {
    expect(headingLine(line)).toBeNull();
  });
});
