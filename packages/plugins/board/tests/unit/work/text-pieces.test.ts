import { describe, expect, it } from 'bun:test';
import { letterForLetter, textPieces } from '../../../contract/index.ts';

/** A TEXT TAKEN APART WHERE A PAGE WOULD PART IT ANYWAY. Made-up words. */

const plain = (text: string): readonly string[] => textPieces(text).map(each => each.plain);
const FENCE = '```';

describe('the pieces of a text', () => {
  it('are cut at its empty lines', () => {
    expect(plain('# The bed\n\nIt is wet.\nAnd dark.\n\n\n> So be it.\n')).toEqual([
      '# The bed',
      'It is wet.\nAnd dark.',
      '> So be it.',
    ]);
  });

  it('keep a list with the words that stand in it, and a block of code whole', () => {
    expect(plain('- peas\n\n  in May\n\n  ```sh\n  dig\n\n  rake\n  ```\n\nDone.').at(-1)).toBe('Done.');
    expect(plain('- peas\n\n  in May\n\nDone.')).toEqual(['- peas\n\n  in May', 'Done.']);
    expect(plain(`${FENCE}sh\ndig\n\nrake\n${FENCE}\n\nDone.`)).toEqual([`${FENCE}sh\ndig\n\nrake\n${FENCE}`, 'Done.']);
  });

  it('keep the number an item was written with', () => {
    expect(textPieces('1. dig\n\n2. rake').map(each => each.written)).toEqual(['1. dig', '2. rake']);
  });

  it('are the whole text in its order, written for the page as the whole is', () => {
    const text = [
      '# The *bed*',
      'See [the plan](plan.md) for $5.',
      '- a\n\n  - b\n\n    c',
      '| a | b |\n|---|---|\n| 1 | 2 | 3 |',
      `${FENCE}odd words\nx\n\ny\n${FENCE}`,
      '    four in\n\n    and more',
      ':::llm\nthe leek\n:::',
      '~~~\nnever closed\n\n# no title',
    ].join('\n\n');
    const signs = (each: string): string => each.replace(/\s+/gu, '');
    const pieces = textPieces(text);
    expect(pieces.length).toBeGreaterThan(6);
    expect(signs(pieces.map(each => each.written).join(''))).toBe(signs(letterForLetter(text)));
    expect(signs(pieces.map(each => each.plain).join(''))).toBe(signs(text));
  });

  it('of an empty text are none', () => {
    expect(textPieces('\n\n')).toEqual([]);
  });
});
