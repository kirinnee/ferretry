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
  test('is found in every sentence the Board writes about stored data, money, security, a limit and what is hard to undo', async () => {
    const board = new URL('../../../../board/daemon/lib/work/', import.meta.url);
    const written: string[] = [];
    for (const file of ['plan-item.ts', 'design-item.ts'])
      for (const [, , sentence = ''] of (await Bun.file(new URL(file, board)).text()).matchAll(
        /^ {2}'?(money|data|security|hard-to-undo|hard-to-undo-risk|crossed-bound)'?: '([^']+)',$/gmu,
      ))
        written.push(sentence);
    expect(written).toHaveLength(7);
    for (const sentence of written) expect(yesWarnings(`**Before you say yes:** ${sentence}`)).toBe(sentence);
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
