import { describe, expect, it } from 'bun:test';
import { NOTHING_LEFT_OUT, START_LEFT_OUT } from '../../../app/features/time/left-out.ts';
import { waitsLeftOutLine } from '../../../app/features/time/waits-left-out.ts';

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
