import { describe, expect, test } from 'bun:test';
import type { RedactionScope } from '../../../contract/bound.ts';
import { REDACTION_MASK_LIMITS } from '../../../contract/bus/index.ts';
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
