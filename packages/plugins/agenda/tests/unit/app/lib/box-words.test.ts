/** The words of the message box as a part of an answer: what they become, and when they are too long for one. Made-up words. */
import { describe, expect, it } from 'bun:test';
import { FORM_ANSWER_LIMIT } from '../../../../app/lib/ask-answer.ts';
import { isTooLong, tooLong, withWords } from '../../../../app/lib/box-words.ts';

describe('the words of the message box in an answer', () => {
  it('stay words where no field was touched, and go beside the fields and the pick otherwise', () => {
    expect(withWords({ type: 'form', values: {} }, 'only half a can')).toEqual({
      type: 'words',
      text: 'only half a can',
    });
    expect(withWords({ type: 'form', values: { bed: 'Roses' } }, 'only half a can')).toEqual({
      type: 'form',
      values: { bed: 'Roses' },
      text: 'only half a can',
    });
    expect(withWords({ type: 'form', values: {} }, '')).toEqual({ type: 'form', values: {} });
    expect(withWords({ type: 'words', text: 'the first' }, 'the second')).toEqual({ type: 'words', text: 'the first' });
  });

  it('are too long past the limit: the sentence says by how much, and that the arrow takes them alone', () => {
    const over = 'w'.repeat(FORM_ANSWER_LIMIT + 7);
    expect([isTooLong(over), isTooLong(over.slice(7))]).toEqual([true, false]);
    expect(tooLong(over.slice(7))).toBeUndefined();
    expect(tooLong(over)).toBe('That is 7 characters too long for an answer. Make it shorter.');
    expect(tooLong(over, true)).toBe(
      'That is 7 characters too long for an answer. Make it shorter, or send it alone first, with the arrow.',
    );
  });
});
