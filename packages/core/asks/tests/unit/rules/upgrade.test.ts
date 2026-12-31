import { describe, expect, test } from 'bun:test';
import { AsksRulesFile } from '../../../contract/rules.ts';
import { widenRuleLimits } from '../../../contract/rules.upgrade.ts';

describe('the rules file, format 1 to 2', () => {
  test('a format 1 body (20 rules in force, 240 characters each) is a whole format 2 body and passes through as it is', () => {
    const old = {
      last: 1,
      rules: [
        {
          id: 'R1',
          words: 'write plainly',
          at: '2026-12-24T20:00:00.000Z',
          source: 'owner-message',
          writtenBy: 'owner',
        },
      ],
    };
    expect(widenRuleLimits(old)).toEqual(old);
    expect(AsksRulesFile.schema?.safeParse(widenRuleLimits(old)).success).toBe(true);
  });

  test('what is not a rules body is refused, and the file declares format 2', () => {
    expect(() => widenRuleLimits({ nothing: true })).toThrow();
    expect(AsksRulesFile.format).toBe(2);
  });
});
