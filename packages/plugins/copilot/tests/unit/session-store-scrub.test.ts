import { describe, expect, test } from 'bun:test';
import type { JsonValue } from '@ferretry/std';
import { scrub } from '../../daemon/adapters/session-store.ts';

/** CORE-4c-6: the masking walk keeps a JSON array an array (it once came back as an object, {"0": ...}). */
const mask = async (text: string): Promise<string> => text.replaceAll('SECRET', '[masked]');

describe('the masking walk over tool data', () => {
  test('an array stays an array, its strings masked, its other items untouched', async () => {
    const value: JsonValue = { command: 'echo SECRET', nested: ['SECRET', 4, null, ['SECRET'], { deep: ['SECRET'] }] };
    const actual = await scrub(value, mask);
    expect(actual).toEqual({
      command: 'echo [masked]',
      nested: ['[masked]', 4, null, ['[masked]'], { deep: ['[masked]'] }],
    });
    expect(Array.isArray((actual as { nested: unknown }).nested)).toBe(true);
    expect(Array.isArray(await scrub(['SECRET'], mask))).toBe(true);
  });

  test('a scalar and an empty array come back as they are', async () => {
    expect(await scrub(7, mask)).toBe(7);
    expect(await scrub([], mask)).toEqual([]);
  });
});
