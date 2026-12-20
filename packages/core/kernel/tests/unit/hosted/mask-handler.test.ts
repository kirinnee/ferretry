import { describe, expect, test } from 'bun:test';
import type { RedactionScope } from '../../../contract/bound.ts';
import { maskWireBytes, REDACTION_MASK_LIMITS } from '../../../contract/bus/index.ts';
import { MASK_METHOD, maskHandler } from '../../../host/hosted/lib/mask-handler.ts';

const SECRET = 'sk-live-0123456789abcdef';
const context = {} as never;

const scope = (over: Partial<RedactionScope> = {}): RedactionScope =>
  ({
    text: (s: string) => s.replaceAll(SECRET, '[MASKED]'),
    heldBack: (s: string) => (s.endsWith('sk-live-0123') ? 12 : 0),
    cells: grid => grid,
    ...over,
  }) as RedactionScope;
const redaction = (over: Partial<RedactionScope> = {}) => ({
  read: async <T>(fn: (s: RedactionScope) => T | Promise<T>) => await fn(scope(over)),
});
const ask = (body: unknown, over: Partial<RedactionScope> = {}) => maskHandler(redaction(over))(body as never, context);

describe('the daemon masking for a hosted process', () => {
  test('masks every text, and holds back what could still be the start of a longer secret', async () => {
    const long = 'x'.repeat(30);
    const reply = await ask({ ferret: 'oak', texts: [`use ${SECRET} now`, 'plain', long, 'key sk-live-0123'] });
    expect(reply).toEqual({
      ok: true,
      value: {
        masked: ['use [MASKED] now', 'plain', long, 'key sk-live-0123'],
        // a secret inside the held tail holds the whole partial; a short text is held whole; the held tail is cut from a safe one
        partial: ['', '', 'x'.repeat(19), 'key '],
      },
    });
  });

  test('a scope with no way to say what to hold back holds the whole partial; the async form is used when it has one', async () => {
    const replied = await ask(
      { ferret: 'oak', texts: ['abc'] },
      { heldBack: undefined, textAsync: async s => s.toUpperCase() },
    );
    expect(replied).toEqual({ ok: true, value: { masked: ['ABC'], partial: [''] } });
  });

  test('an unreadable request, one over its limits, and a refused or failing mask each answer no: never an unmasked text', async () => {
    const bad = await ask({ ferret: '', texts: [] });
    expect(bad.ok === false && bad.error.code === 'refused' && bad.error.reason).toBe('bad-request');
    expect((await ask({ ferret: 'oak', texts: 'no' })).ok).toBe(false);
    const many = await ask({
      ferret: 'oak',
      texts: Array.from({ length: REDACTION_MASK_LIMITS.texts + 1 }, () => 'x'),
    });
    expect(many.ok).toBe(false);
    const big = await ask({ ferret: 'oak', texts: ['x'.repeat(REDACTION_MASK_LIMITS.bytes + 1)] });
    expect(big.ok === false && big.error.code).toBe('too-large');
    const failing = await ask(
      { ferret: 'oak', texts: ['x'] },
      {
        text: () => {
          throw new Error('too long to mask');
        },
      },
    );
    expect(failing.ok === false && failing.error.code).toBe('failed');
    const unavailable = await maskHandler({ read: () => Promise.reject(new Error('Masking is unavailable')) })(
      { ferret: 'oak', texts: ['x'] } as never,
      context,
    );
    expect(unavailable.ok === false && unavailable.error.code).toBe('failed');
  });
});

describe('what the engine is told of redaction.mask', () => {
  test('a completed answer is never replayed: the masks may have changed since', () => {
    expect(MASK_METHOD).toEqual({ effect: 'none', replay: false });
  });
});

describe('long texts and the size of a batch as it is sent', () => {
  // The stand-in scope refuses a sync text or heldBack over 64 KiB, as the vault's does.
  const SYNC = 64 * 1024;
  const strict = (secretTail = ''): Partial<RedactionScope> => ({
    text: (s: string) => {
      if (s.length > SYNC) throw new Error('use textAsync');
      return s.replaceAll(SECRET, '[MASKED]');
    },
    textAsync: async (s: string) => s.replaceAll(SECRET, '[MASKED]'),
    heldBack: (s: string) => {
      if (s.length > SYNC) throw new Error('too large for heldBack');
      return secretTail !== '' && s.endsWith(secretTail) ? secretTail.length : 0;
    },
  });

  test('an ordinary 65 KiB text is masked whole and its partial holds back only its tail', async () => {
    const long = 'a'.repeat(65 * 1024);
    const reply = await ask({ ferret: 'oak', texts: [long] }, strict());
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    const value = reply.value as { masked: string[]; partial: string[] };
    expect(value.masked[0]).toBe(long);
    expect(value.partial[0]).toBe('a'.repeat(65 * 1024 - 11));
  });

  test('a long text that ends in the start of a secret holds that start back, and a secret inside it is masked', async () => {
    const long = `${'b'.repeat(70_000)} ${SECRET} ${'c'.repeat(40_000)}sk-live-0123`;
    const reply = await ask({ ferret: 'oak', texts: [long] }, strict('sk-live-0123'));
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    const value = reply.value as { masked: string[]; partial: string[] };
    expect(value.masked[0]).toContain('[MASKED]');
    expect(value.masked[0]).not.toContain(SECRET);
    expect(value.partial[0]?.endsWith('c'.repeat(40_000))).toBe(true);
    expect(value.partial[0]).not.toContain('sk-live');
  });

  test('a long text whose tail cannot be judged within the sync limit is held whole, never shown', async () => {
    const long = `${'d'.repeat(40_000)}${'\ufffd'.repeat(40_000)}`;
    const reply = await ask({ ferret: 'oak', texts: [long] }, strict());
    expect(reply.ok).toBe(true);
    if (!reply.ok) return;
    expect((reply.value as { partial: string[] }).partial).toEqual(['']);
  });

  test('the batch limit is the size AS SENT: escapes count, so many quotes are over where their raw bytes are not', async () => {
    const quotes = '"'.repeat(REDACTION_MASK_LIMITS.bytes / 2 + 100);
    expect(Buffer.byteLength(quotes, 'utf8')).toBeLessThan(REDACTION_MASK_LIMITS.bytes);
    expect(maskWireBytes([quotes])).toBeGreaterThan(REDACTION_MASK_LIMITS.bytes);
    const reply = await ask({ ferret: 'oak', texts: [quotes] });
    expect(reply.ok === false && reply.error.code).toBe('too-large');
  });

  test('an answer that would not fit one response is too-large, not cut: masked and partial together are measured as sent', async () => {
    const wide = 'e'.repeat(REDACTION_MASK_LIMITS.bytes - 16);
    const reply = await ask(
      { ferret: 'oak', texts: [wide] },
      { textAsync: async s => `${s}${s}${s}${s}`, text: s => `${s}${s}${s}${s}` },
    );
    expect(reply.ok === false && reply.error.code).toBe('too-large');
  });

  test('maskWireBytes counts the encoded array, quotes and escapes included', () => {
    expect(maskWireBytes([])).toBe(2);
    expect(maskWireBytes(['a', 'b'])).toBe(JSON.stringify(['a', 'b']).length);
    expect(maskWireBytes(['\u00e9'])).toBe(new TextEncoder().encode(JSON.stringify(['\u00e9'])).length);
  });
});
