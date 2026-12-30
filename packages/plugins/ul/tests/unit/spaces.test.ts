import { describe, expect, test } from 'bun:test';
import { partKey } from '../../contract/spaces.ts';

describe("a part's name as UL compares it", () => {
  test('runs of blanks are one space, the ends are trimmed, case is the same', () => {
    expect(partKey('Order Intake')).toBe('order intake');
    expect(partKey('  ORDER \t  intake  ')).toBe('order intake');
  });

  test('empty, over 40 letters, and with a control character are no name; 40 letters are one', () => {
    expect(partKey('   ')).toBeUndefined();
    expect(partKey('a'.repeat(41))).toBeUndefined();
    expect(partKey('a'.repeat(40))).toBe('a'.repeat(40));
    expect(partKey('bad\u0001name')).toBeUndefined();
  });
});
