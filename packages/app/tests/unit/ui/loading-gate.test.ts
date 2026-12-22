import { describe, expect, test } from 'bun:test';
import { LOADING_DELAY_MS, LOADING_FADE_MS, loadingGateStyle } from '../../../src/ui/loading-gate.ts';

describe('the loader threshold', () => {
  test('is 300 ms', () => {
    expect(LOADING_DELAY_MS).toBe(300);
  });

  test('the style carries the default threshold and any override', () => {
    const style = (delayMs?: number): Record<string, unknown> => ({ ...loadingGateStyle(delayMs) });
    expect(style()).toEqual({ '--loading-delay': '300ms', '--loading-fade': `${LOADING_FADE_MS}ms` });
    expect(style(120)['--loading-delay']).toBe('120ms');
  });
});
