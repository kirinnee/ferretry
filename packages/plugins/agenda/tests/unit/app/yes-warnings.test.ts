/** Of the note before a yes five sentences are kept. Made-up words only. */
import { describe, expect, test } from 'bun:test';
import { yesWarnings } from '../../../app/lib/yes-warnings.ts';

describe('what a yes can do that matters', () => {
  test('is kept in the words of the note, in their order, and nothing else of it', () => {
    expect(
      yesWarnings(
        'It waits.\n\n**Before you say yes:** It can spend money. It has a step that names no way back. It is hard to undo.\n\n- a plan',
      ),
    ).toBe('It can spend money. It is hard to undo.');
    expect(yesWarnings('**Before you say yes:** The work changes stored data, or is hard to undo.')).toBe(
      'The work changes stored data, or is hard to undo.',
    );
  });
  test('is nothing where the note has none of them, and a ferret’s own words are no note', () => {
    for (const where of [
      undefined,
      'It is hard to undo.',
      '- **Before you say yes:** It is hard to undo.',
      '**Before you say yes:** The design has 18 pages.',
    ])
      expect(yesWarnings(where)).toBeUndefined();
  });
});
