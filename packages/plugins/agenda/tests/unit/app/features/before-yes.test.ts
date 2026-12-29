/** THE NOTE BEFORE A YES IS WHOLE: what it announces with ":" stands in the list under it. Made-up words only. */
import { describe, expect, test } from 'bun:test';
import { noteOf } from '../../../../app/features/agenda/before-yes.tsx';

describe('the note before a yes', () => {
  const NOTE = '**Before you say yes:** The spec makes 2 decisions you have not made yet, in its own words:';
  const LIST = '- one page\n- a green cover';
  test('brings the decisions it announces, which stand in a list of their own, and nothing after them', () => {
    expect(noteOf(`It waits.\n\n${NOTE}\n\n${LIST}\n\n- a plan\n\nSay whether.`)).toBe(`${NOTE}\n\n${LIST}`);
    expect(noteOf(`${NOTE}\n\nSay whether.`)).toBe(NOTE);
  });
  test('without ":" it is one paragraph, and a ferret’s own words behind a list mark are none', () => {
    const plain = '**Before you say yes:** It is hard to undo.';
    expect(noteOf(`It waits.\n\n${plain}\n\n${LIST}`)).toBe(plain);
    expect(noteOf(`It waits.\n\n- ${plain}`)).toBeUndefined();
    expect(noteOf(undefined)).toBeUndefined();
  });
});
