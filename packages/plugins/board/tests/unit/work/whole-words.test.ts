import { describe, expect, test } from 'bun:test';
import { quotedWhole, wholeName } from '../../../daemon/lib/work/whole-words.ts';

describe('words in the first line of an item, whole or not at all', () => {
  test('a name stands between quotes on one line when all of it fits, and is left out when it is empty or too long', () => {
    expect(wholeName('  Zinc\n docs ', 20)).toBe('“Zinc docs”');
    expect(wholeName('x'.repeat(20), 20)).toBe(`“${'x'.repeat(20)}”`);
    expect(wholeName('x'.repeat(21), 20)).toBeUndefined();
    expect(wholeName('  \n ', 20)).toBeUndefined();
  });

  test('words stand whole on lines of their own with "> ", written letter for letter; none that do not fit, and none when there are none', () => {
    expect(quotedWhole('Sow in March.\n\nWater *twice*.', 100)).toEqual(['> Sow in March.', '> Water \\*twice\\*.']);
    expect(quotedWhole('x'.repeat(101), 100)).toEqual([]);
    // The room is for the lines as written: sixty marks need a backslash each.
    expect(quotedWhole('*'.repeat(60), 100)).toEqual([]);
    expect(quotedWhole(' \n ', 100)).toEqual([]);
  });
});
