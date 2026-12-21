import { describe, expect, it } from 'bun:test';
import {
  launchCompactAt,
  launchContextWindow,
  launchWindow,
  resolveLaunchCompactAt,
} from '../../../daemon/lib/launch-compact-at.ts';

const facts = {
  defaultModel: 'small',
  models: [
    { id: 'small', context: 128_000 },
    { id: 'big', context: 1_000_000 },
    { id: 'plain' },
    { id: 'owned', context: 300_000, contextOwn: true as const },
  ],
};

describe('launchContextWindow (the usable window of windowOf)', () => {
  it('should use the declared window of the model the launch names, else the login’s default model', () => {
    expect(launchContextWindow('claude-code', 'big', facts)).toBe(1_000_000);
    expect(launchContextWindow('claude-code', undefined, facts)).toBe(128_000);
  });

  it('should let a [1m] selector state 1M over a smaller declared window, and ignore the selector otherwise', () => {
    expect(launchContextWindow('claude-code', 'small[1m]', facts)).toBe(1_000_000);
    expect(launchContextWindow('claude-code', 'small[fast]', facts)).toBe(128_000);
    expect(launchContextWindow('claude-code', 'unlisted[1m]', facts)).toBe(1_000_000);
  });

  it('should be UNKNOWN, never 200,000, for a model that states no window', () => {
    expect(launchContextWindow('claude-code', 'plain', facts)).toBeUndefined();
    expect(launchContextWindow('claude-code', 'unlisted', facts)).toBeUndefined();
    expect(launchContextWindow('claude-code', undefined, { models: [] })).toBeUndefined();
  });

  it('should use 95 % of a listed window on Codex, and the owner’s own number as it stands', () => {
    expect(launchContextWindow('codex', 'big', { models: [{ id: 'big', context: 500_000 }] })).toBe(475_000);
    expect(launchContextWindow('codex', 'owned', facts)).toBe(300_000);
    expect(launchWindow('codex', 'owned', facts)).toEqual({ full: 300_000, usable: 300_000, source: 'owner' });
  });

  it('should let a harness report beat the list, and the owner beat the report', () => {
    expect(launchWindow('codex', 'big', facts, 475_000)?.usable).toBe(475_000);
    expect(launchWindow('codex', 'big', facts, 475_000)?.source).toBe('harness');
    expect(launchWindow('codex', 'owned', facts, 475_000)?.usable).toBe(300_000);
  });
});

describe('resolveLaunchCompactAt (v4 resolveCompactAt)', () => {
  it('should use the login’s default when the ferret has none and it fits the window', () => {
    expect(resolveLaunchCompactAt({ own: undefined, accountDefault: 200_000, window: 200_000 })).toBe(200_000);
  });

  it('should let the ferret’s own number win, and its own auto suppress a numeric default', () => {
    expect(resolveLaunchCompactAt({ own: 300_000, accountDefault: 200_000, window: 1_000_000 })).toBe(300_000);
    expect(resolveLaunchCompactAt({ own: 'auto', accountDefault: 200_000, window: 1_000_000 })).toBeUndefined();
  });

  it('should write nothing for Auto, or for a value the model’s window cannot honour', () => {
    expect(resolveLaunchCompactAt({ own: undefined, accountDefault: undefined, window: 200_000 })).toBeUndefined();
    expect(resolveLaunchCompactAt({ own: undefined, accountDefault: 200_000, window: 128_000 })).toBeUndefined();
  });

  it('should write nothing when the window is unknown: a number cannot be shown to fit it', () => {
    expect(resolveLaunchCompactAt({ own: 300_000, accountDefault: 200_000, window: undefined })).toBeUndefined();
    expect(resolveLaunchCompactAt({ own: undefined, accountDefault: 200_000, window: undefined })).toBeUndefined();
  });

  it('should drop an oversized own value to Auto rather than fall back to the login’s default', () => {
    expect(resolveLaunchCompactAt({ own: 500_000, accountDefault: 100_000, window: 128_000 })).toBeUndefined();
  });
});

describe('launchCompactAt (the resolved trigger, else 1M for a model KNOWN to hold it: the Claude 400k screen)', () => {
  it('should write 1M on Auto for a model whose window is known to be 1M or more, so Claude never offers its 400k screen', () => {
    expect(launchCompactAt({ own: undefined, accountDefault: undefined, window: 1_000_000 })).toBe(1_000_000);
    expect(launchCompactAt({ own: 'auto', accountDefault: 200_000, window: 1_000_000 })).toBe(1_000_000);
    expect(launchCompactAt({ own: undefined, accountDefault: undefined, window: 2_000_000 })).toBe(1_000_000);
  });

  it('should write nothing on Auto for a window below 1M or unknown: Claude may not know it, so no window larger than it can hold', () => {
    expect(launchCompactAt({ own: undefined, accountDefault: undefined, window: 999_999 })).toBeUndefined();
    expect(launchCompactAt({ own: 'auto', accountDefault: undefined, window: 200_000 })).toBeUndefined();
    expect(launchCompactAt({ own: undefined, accountDefault: undefined, window: undefined })).toBeUndefined();
    expect(launchCompactAt({ own: undefined, accountDefault: 200_000, window: undefined })).toBeUndefined();
  });

  it('should let a resolved own value or login default win, written exactly as resolveLaunchCompactAt says', () => {
    expect(launchCompactAt({ own: 300_000, accountDefault: 200_000, window: 1_000_000 })).toBe(300_000);
    expect(launchCompactAt({ own: undefined, accountDefault: 200_000, window: 1_000_000 })).toBe(200_000);
    expect(launchCompactAt({ own: undefined, accountDefault: 128_000, window: 128_000 })).toBe(128_000);
  });

  it('should fall an oversized value back to Auto, which on a known 1M window is 1M and on a smaller one nothing', () => {
    expect(launchCompactAt({ own: 2_000_000, accountDefault: undefined, window: 1_000_000 })).toBe(1_000_000);
    expect(launchCompactAt({ own: 500_000, accountDefault: 100_000, window: 128_000 })).toBeUndefined();
  });
});
