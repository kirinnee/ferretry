import { describe, expect, it } from 'bun:test';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';
import { KeyedMatcher } from '../../../../daemon/lib/secrets/keyed-matcher.ts';
import { VaultRedaction } from '../../../../daemon/lib/secrets/read-scope.ts';
import { SecretRedactor } from '../../../../daemon/lib/secrets/redaction.ts';

/**
 * `heldBack` (reply streaming, `docs/reply-streaming.md`): how many trailing characters of a GROWING text could be the
 * start of a value. It is the cut output's rule answered as a length: a prefix of 12+ characters is found by the matcher's
 * anchor (or a plain value's exact prefix), and a shorter one cannot be, so the last 11 are always held.
 */
const KEY = `sk-ant-api03-${'Zq8vR2mXk9LpT4wYb7NcHd3FjS6gAe1UoIx'.repeat(2)}`;
const build = async () => await KeyedMatcher.build(new Map([['ANTHROPIC', KEY]]));
const heldOf = async (text: string): Promise<number> =>
  await new SecretRedactor({ matcher: build }).batch(scrub => scrub.heldBack(text));

describe('heldBack: the tail of a growing text that could still become a value', () => {
  it('should always hold the last 11 characters, or the whole of a shorter text', async () => {
    expect(await heldOf('a plain sentence that mentions nothing secret')).toBe(11);
    expect(await heldOf('short')).toBe(5);
    expect(await heldOf('')).toBe(0);
  });

  it('should hold from where a value of 12+ characters begins once its prefix has been written', async () => {
    // Arrange — the key's first 12 characters, then more, still short of the whole value.
    const partial = KEY.slice(0, 30);

    // Act / Assert
    expect(await heldOf(`the key is ${partial}`)).toBe(30);
    expect(await heldOf(`the key is ${KEY.slice(0, 12)}`)).toBe(12);
  });

  it('should hold only the blank once the whole value is written (the mask covers it)', async () => {
    expect(await heldOf(`the key is ${KEY} and then some more text`)).toBe(11);
  });

  it('should not count a trailing replacement character as one of the last 11', async () => {
    expect(await heldOf('some text here��')).toBe(13);
  });

  it('should hold a plain value’s exact prefix, longer than 11 when the value is', async () => {
    // Arrange — a typed value, held for this one read.
    const values = new EphemeralValues({ now: () => 1_000_000 });
    const typed = 'typed-secret-value-0123456789';
    values.hold('s', typed, 'typed');
    const redaction = new VaultRedaction({ values: async () => new Map<string, string>() }, scrub =>
      values.compose(scrub),
    );

    // Act
    const held = await redaction.read(scope => scope.heldBack?.(`say ${typed.slice(0, 20)}`));
    const none = await redaction.read(scope => scope.heldBack?.('nothing to see'));

    // Assert
    expect(held).toBe(20);
    expect(none).toBe(11);
  });

  it('should throw above 64 KiB like the synchronous text, and after its read ended', async () => {
    // Arrange
    const redaction = new VaultRedaction({ matcher: build });
    let escaped: { heldBack?: (s: string) => number } | undefined;
    await redaction.read(scope => {
      escaped = scope;
    });

    // Act / Assert
    await expect(heldOf('x'.repeat(64 * 1024 + 1))).rejects.toThrow(/too large for the synchronous heldBack/);
    expect(() => escaped?.heldBack?.('x')).toThrow(/after the read that opened it ended/);
  });
});
