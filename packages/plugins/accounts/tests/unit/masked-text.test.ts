import { describe, expect, test } from 'bun:test';
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import { maskedText } from '../../daemon/lib/masked-text.ts';

/**
 * CORE-4c-6: an Accounts reply is masked through the sliced `textAsync` with the masks the synchronous `text` gave, and a vault
 * that fails gives nothing.
 */
const SECRET = 'hunter2-accounts-secret';
const star = (text: string): string => text.split(SECRET).join('[redacted:KEY]');
const redaction = (overrides: Partial<RedactionScope> = {}): Redaction => ({
  read: async fn =>
    await fn({
      text: text => {
        if (text.length > 64 * 1024)
          throw new Error(`${text.length} characters are too large for the synchronous text`);
        return star(text);
      },
      textAsync: async text => star(text),
      cells: grid => grid,
      lines: lines => lines.map(star),
      ...overrides,
    }),
});

describe('an Accounts reply is masked through the sliced text', () => {
  test('a 200 KiB stderr with planted secrets: masked as the synchronous text would, and the sync text is never asked', async () => {
    const text = `${SECRET} ${'error line\n'.repeat(20_000)}${SECRET}`;
    expect(text.length).toBeGreaterThan(64 * 1024);
    const actual = await maskedText(redaction(), text);
    expect(actual).toBe(star(text));
    expect(actual).not.toContain(SECRET);
  });

  test('a short text is masked as before', async () => {
    expect(await maskedText(redaction(), `a ${SECRET} b`)).toBe('a [redacted:KEY] b');
  });

  test('a scope with no textAsync answers the synchronous text, as it always did', async () => {
    expect(await maskedText(redaction({ textAsync: undefined }), `a ${SECRET}`)).toBe('a [redacted:KEY]');
  });

  test('a mask that fails fails the read: nothing unmasked comes back', async () => {
    const failing = redaction({
      textAsync: async () => {
        throw new Error('the vault is damaged');
      },
    });
    await expect(maskedText(failing, `a ${SECRET}`)).rejects.toThrow('the vault is damaged');
  });
});
