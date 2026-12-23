import { describe, expect, it } from 'bun:test';
import { NOTHING_LEFT_OUT, START_LEFT_OUT } from '../../../app/features/time/left-out.ts';
import { allWaitsLeftOutLine, waitsLeftOutLine } from '../../../app/features/time/waits-left-out.ts';

describe('the line when every long wait is left out', () => {
  it('says what they are and what leaves them out, and only when none is left to list', () => {
    const waits = [{ kind: 'idle' as const }, { kind: 'none' as const }, { kind: 'idle' as const }];
    expect(allWaitsLeftOutLine(waits, START_LEFT_OUT)).toBe(
      'All 3 long waits are idle or not recorded, and the filter leaves those out.',
    );
    expect(allWaitsLeftOutLine([{ kind: 'idle' }], START_LEFT_OUT)).toBe(
      'All 1 long waits are idle, and the filter leaves those out.',
    );
    expect(allWaitsLeftOutLine([...waits, { kind: 'ci' as const }], START_LEFT_OUT)).toBeUndefined();
    expect(allWaitsLeftOutLine([], START_LEFT_OUT)).toBeUndefined();
    expect(allWaitsLeftOutLine(waits, NOTHING_LEFT_OUT)).toBeUndefined();
  });
});

describe('the line under Longest waits', () => {
  it('says how many waits the filter took out and of which kind, and nothing when none', () => {
    const waits = [
      { kind: 'idle' as const },
      { kind: 'idle' as const },
      { kind: 'ci' as const },
      { kind: 'none' as const },
    ];
    expect(waitsLeftOutLine(waits, START_LEFT_OUT)).toBe(
      '3 waits are not listed: idle, nothing recorded are left out in the filter.',
    );
    expect(waitsLeftOutLine([{ kind: 'idle' }], START_LEFT_OUT)).toBe(
      '1 wait is not listed: idle is left out in the filter.',
    );
    expect(waitsLeftOutLine(waits, NOTHING_LEFT_OUT)).toBeUndefined();
    expect(waitsLeftOutLine([{ kind: 'ci' }], START_LEFT_OUT)).toBeUndefined();
    expect(waitsLeftOutLine([], START_LEFT_OUT)).toBeUndefined();
  });
});
