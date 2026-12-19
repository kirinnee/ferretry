import { describe, expect, it } from 'bun:test';
import { KeyedMatcher } from '../../../../daemon/lib/secrets/keyed-matcher.ts';
import { VaultRedaction } from '../../../../daemon/lib/secrets/read-scope.ts';
import { SecretRedactor, scrubValues } from '../../../../daemon/lib/secrets/redaction.ts';

/**
 * CORE-4c-5: the SYNCHRONOUS `text` takes at most 64 KiB (65,536 characters) and throws above that, like `cells` and `lines`:
 * it cannot hand the event loop back, so a caller whose text may be large uses `textAsync`. The throw carries only a size
 * and returns nothing, so no unmasked character leaves. Under the cap, the masks are the ones it always gave.
 */
const KEY = `sk-ant-api03-${'Zq8vR2mXk9LpT4wYb7NcHd3FjS6gAe1UoIx'.repeat(3)}`;
const CAP = 64 * 1024;
const build = async () => await KeyedMatcher.build(new Map([['ANTHROPIC', KEY]]));
const redaction = async () => new VaultRedaction({ matcher: build });
const sized = (size: number): string => `${'x'.repeat(size - KEY.length - 5)}key=${KEY}.`.padEnd(size, 'y');

describe('the sync text of the vault fails closed above 64 KiB', () => {
  it('a scope text of 64 KiB + 1 throws a size sentence and no part of the text', async () => {
    const text = sized(CAP + 1);
    expect(text.length).toBe(CAP + 1);
    let failure: unknown;
    let result: unknown;
    try {
      result = await (await redaction()).read(scope => scope.text(text));
    } catch (error) {
      failure = error;
    }
    expect(result).toBeUndefined();
    expect(failure).toBeInstanceOf(Error);
    const said = `${(failure as Error).message}\n${(failure as Error).stack ?? ''}`;
    expect(said).toMatch(/65537 characters are too large for the synchronous text; use textAsync/);
    expect(said).not.toContain(KEY);
    expect(said).not.toContain(KEY.slice(0, 20));
  });

  it('a batch scrub text of 64 KiB + 1 throws too, and so does the cut form', async () => {
    const redactor = new SecretRedactor({ matcher: build });
    const text = sized(CAP + 1);
    await expect(redactor.batch(scrub => scrub.text(text))).rejects.toThrow(/too large for the synchronous text/);
    await expect(redactor.batch(scrub => scrub.text(text, true))).rejects.toThrow(/too large for the synchronous text/);
  });

  it('exactly 64 KiB is masked, with the same masks as the async path', async () => {
    const text = sized(CAP);
    const sync = await (await redaction()).read(scope => scope.text(text));
    const asynchronous = await (await redaction()).read(async scope => await scope.textAsync?.(text));
    expect(sync).toBe(asynchronous as string);
    expect(sync).not.toContain(KEY);
    expect(sync).toContain('[redacted:ANTHROPIC]');
    expect(sync).toBe(text.replace(KEY, '[redacted:ANTHROPIC]'));
  });

  it('a short text is masked as before, a cut text keeps its blank, and a revoked scrub still throws', async () => {
    const redactor = new SecretRedactor({ matcher: build });
    expect(await redactor.batch(scrub => scrub.text(`a ${KEY} b`))).toBe('a [redacted:ANTHROPIC] b');
    expect(await redactor.batch(scrub => scrub.text(`out ${KEY.slice(0, 8)}`, true))).toContain('…[cut]');
    const matcher = await build();
    let live = true;
    const scrub = scrubValues(() => {
      if (!live) throw new Error('revoked');
      return { transient: new Map(), matchers: [matcher] };
    });
    expect(scrub.text(`k ${KEY}`)).toBe('k [redacted:ANTHROPIC]');
    live = false;
    expect(() => scrub.text('x')).toThrow('revoked');
  });

  it('the async text of any size is unchanged (the path production takes)', async () => {
    const text = sized(CAP * 3);
    const out = await (await redaction()).read(async scope => await scope.textAsync?.(text));
    expect(out).toBe(text.replace(KEY, '[redacted:ANTHROPIC]'));
  });
});
