import { describe, expect, it } from 'bun:test';
import { EXTENDED_CONTEXT_WINDOW, usableOf, windowOf } from '../../../contract/context-window.ts';

describe('windowOf: the one context-window function', () => {
  it('should let the OWNER’s number beat the harness report, which beats the list', () => {
    expect(windowOf({ harness: 'codex', owner: 300_000, reported: 475_000, listed: 500_000 })).toEqual({
      full: 300_000,
      usable: 300_000,
      source: 'owner',
    });
    expect(windowOf({ harness: 'codex', reported: 475_000, listed: 1_050_000 })).toEqual({
      full: 1_050_000,
      usable: 475_000,
      source: 'harness',
    });
    expect(windowOf({ harness: 'codex', listed: 500_000 })).toEqual({ full: 500_000, usable: 475_000, source: 'list' });
  });

  it('should give gpt-6.x-sol 475,000 usable of its 500,000 listed window on Codex', () => {
    expect(windowOf({ harness: 'codex', listed: 500_000 })?.usable).toBe(475_000);
    expect(usableOf('codex', 500_000)).toBe(475_000);
  });

  it('should use the whole window where the harness has no usable share', () => {
    expect(windowOf({ harness: 'claude-code', listed: 1_000_000 })).toEqual({
      full: 1_000_000,
      usable: 1_000_000,
      source: 'list',
    });
    expect(usableOf('somebody-new', 777)).toBe(777);
  });

  it('should be UNKNOWN when nothing states the window, never a guessed 200,000', () => {
    expect(windowOf({ harness: 'claude-code' })).toBeUndefined();
    expect(windowOf({ harness: 'codex' })).toBeUndefined();
  });

  it('should let a [1m] selector state a million tokens in place of the list, and still yield to a report and the owner', () => {
    expect(windowOf({ harness: 'claude-code', listed: 200_000, extended: true })?.usable).toBe(EXTENDED_CONTEXT_WINDOW);
    expect(windowOf({ harness: 'claude-code', extended: true })?.source).toBe('list');
    expect(windowOf({ harness: 'claude-code', extended: true, reported: 900_000 })).toEqual({
      full: EXTENDED_CONTEXT_WINDOW,
      usable: 900_000,
      source: 'harness',
    });
    expect(windowOf({ harness: 'claude-code', extended: true, owner: 400_000 })?.usable).toBe(400_000);
  });

  it('should never let the report’s full window fall below what it reports', () => {
    expect(windowOf({ harness: 'codex', reported: 475_000 })).toEqual({
      full: 475_000,
      usable: 475_000,
      source: 'harness',
    });
  });
});
