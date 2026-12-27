import { describe, expect, it } from 'bun:test';
import { CaptureValues } from '../../../daemon/worker/capture/values.ts';
import { BrowserCapture } from '../../../daemon/worker/capture/index.ts';
import { observeInputFields } from '../../../daemon/target/lib/fields.ts';
import { FakeWorld } from '../../support/page-world.ts';

describe('worker-private capture masks', () => {
  it('remembers guarded password-change values before insertion, even if the page clears the field', async () => {
    const world = new FakeWorld();
    world.element('#next', 12, ['type', 'password']);
    const seen = await observeInputFields(world.subject, [
      { id: 'next', target: { kind: 'selector', selector: '#next' } },
    ]);
    if (!seen.ok) throw new Error('fixture field not observed');
    const context = { pages: () => [], on: () => undefined };
    const page = { context: () => context } as never;
    const capture = new BrowserCapture(
      async () => {
        throw new Error('no browser needed');
      },
      async () => {
        throw new Error('no compositor needed');
      },
      async work => await work,
      () => 0,
      async () => undefined,
    );
    capture.rememberInput(page, {
      expected: { ...seen.facts, sessionAccount: 'octo' },
      values: [{ field: 'next', text: 'synthetic-guarded-password' }],
    });
    expect(capture.masks(page).text('synthetic-guarded-password')).toBe('[redacted]');
    expect(capture.of(page).hasKnownNodes()).toBe(true);
  });

  describe('a write of several values', () => {
    /** A capture that has seen a write of these values into boxes of a page: the boxes are 'b0', 'b1', ... */
    async function afterWrite(texts: readonly string[]) {
      const world = new FakeWorld();
      for (const at of texts.keys()) world.element(`#b${String(at)}`, 20 + at, ['type', 'text']);
      const seen = await observeInputFields(
        world.subject,
        texts.map((_, at) => ({
          id: `b${String(at)}`,
          target: { kind: 'selector' as const, selector: `#b${String(at)}` },
        })),
      );
      if (!seen.ok) throw new Error('fixture fields not observed');
      const context = { pages: () => [], on: () => undefined };
      const page = { context: () => context } as never;
      const capture = new BrowserCapture(
        async () => {
          throw new Error('no browser needed');
        },
        async () => {
          throw new Error('no compositor needed');
        },
        async work => await work,
        () => 0,
        async () => undefined,
      );
      capture.rememberInput(page, {
        expected: { ...seen.facts, sessionAccount: 'octo' },
        values: texts.map((text, at) => ({ field: `b${String(at)}`, text })),
      });
      return { masks: capture.masks(page), known: capture.of(page).hasKnownNodes() };
    }

    it('should remember a code split over boxes as ONE value: its digits stay readable in an address with a port', async () => {
      const { masks, known } = await afterWrite(['4', '1', '8', '2']);
      expect(masks.url('http://127.0.0.1:48291/x')).toBe('http://127.0.0.1:48291/x');
      expect(masks.text('port 48291, page 8 of 12, 4 1 8 2')).toBe('port 48291, page 8 of 12, 4 1 8 2');
      expect(known).toBe(true);
    });

    it('should mask the whole split code wherever it stands in a text', async () => {
      const { masks } = await afterWrite(['4', '1', '8', '2']);
      expect(masks.text('your code is 4182, thanks')).toBe('your code is [redacted], thanks');
    });

    it('should still remember one value of one character, and each value of an ordinary write', async () => {
      const single = await afterWrite(['x']);
      expect(single.masks.text('an x here')).toBe('an [redacted] here');
      const login = await afterWrite(['ada@example.com', 'made-up-pass']);
      expect(login.masks.text('ada@example.com made-up-pass')).toBe('[redacted] [redacted]');
      const mixed = await afterWrite(['q', 'longer-value']);
      expect(mixed.masks.text('q longer-value')).toBe('[redacted] [redacted]');
    });
  });

  it('replaces each native field mask without keeping prefixes, and retains its last value when cleared', () => {
    const masks = new CaptureValues();
    for (const value of ['h', 'hu', 'hun', 'hunt', 'hunte', 'hunter', 'hunter2']) masks.observe('field', value);
    expect(masks.text('hello hunter hunter2')).toBe('hello hunter [redacted]');
    masks.observe('field', '');
    expect(masks.text('hunter2')).toBe('[redacted]');
    masks.observe('field', 'short');
    expect(masks.text('hunter2 short')).toBe('hunter2 short');
    masks.remember('a');
    expect(masks.text('a')).not.toBe('a');
  });
  it('masks literal metacharacters, longest values first, without matching the replacement again', () => {
    const masks = new CaptureValues();
    for (const value of ['abc', 'abcdef', '.*+$[value](x)', 'redacted']) masks.remember(value);
    expect(masks.text('abcdef abc .*+$[value](x) redacted')).toBe('█ █ █ █');
  });

  it('covers nested text while preserving already-painted image encodings', () => {
    const masks = new CaptureValues();
    masks.remember('synthetic-input');
    expect(
      masks.data({ title: 'synthetic-input', nested: ['synthetic-input'], screenshotBase64: 'synthetic-input' }),
    ).toEqual({ title: '[redacted]', nested: ['[redacted]'], screenshotBase64: 'synthetic-input' });
  });

  it('keeps masking idempotent for short input and preserves private routing facts', () => {
    const masks = new CaptureValues();
    masks.remember('a');
    const once = masks.text('a a');
    expect(masks.text(once)).toBe(once);
    expect(masks.data({ url: 'about:blank' })).toEqual({ url: 'about:blank' });
    expect(masks.data({ id: 'a', title: 'a', path: '/stage/a', scriptOrigin: 'https://a' })).toEqual({
      id: 'a',
      title: '█',
      path: '/stage/a',
      scriptOrigin: 'https://a',
    });
  });

  it('covers native line-ending normalization and ordinary serialized forms', () => {
    const masks = new CaptureValues();
    masks.remember('synthetic-<x>\r\nline');
    for (const value of [
      'synthetic-<x>\nline',
      'synthetic-<x>line',
      'synthetic-&lt;x&gt;\nline',
      JSON.stringify('synthetic-<x>\nline').slice(1, -1),
      encodeURIComponent('synthetic-<x>\nline'),
    ])
      expect(masks.text(value)).toBe('[redacted]');
  });

  it('refuses output after the bounded mask set fills instead of silently forgetting an earlier value', () => {
    const masks = new CaptureValues();
    masks.remember('first-synthetic-input');
    expect(() => masks.remember('x'.repeat(2_097_153))).toThrow(/full/u);
    expect(() => masks.text('first-synthetic-input')).toThrow(/unavailable/u);
  });
});
