import { describe, expect, it } from 'bun:test';
import { heldThenFollowed, leftOrRun } from '../../../daemon/lib/board/section-followups.ts';
import { KeyedSerial } from '../../../daemon/lib/projects/index.ts';

describe('heldThenFollowed', () => {
  it('should run the follow-ups in order once the key is let go, and end only when they have', async () => {
    const serial = new KeyedSerial();
    const seen: string[] = [];

    const answer = await heldThenFollowed(serial, 'k', async follow => {
      follow.push(async () => {
        // Takes the same key again: inside the section this would never end.
        await serial.run('k', async () => void seen.push('first'));
      });
      follow.push(async () => void seen.push('second'));
      seen.push('work');
      return 7;
    });

    expect(answer).toBe(7);
    expect(seen).toEqual(['work', 'first', 'second']);
  });

  it('should still run what was left when the work fails, and answer the failure', async () => {
    const seen: string[] = [];

    const failed = heldThenFollowed(new KeyedSerial(), 'k', async follow => {
      follow.push(async () => void seen.push('followed'));
      throw new Error('the next write failed');
    });

    await expect(failed).rejects.toThrow('the next write failed');
    expect(seen).toEqual(['followed']);
  });
});

describe('leftOrRun', () => {
  it('should run now outside a section, and leave it for the holder inside one', async () => {
    const seen: string[] = [];
    const left: (() => Promise<void>)[] = [];

    await leftOrRun(undefined, async () => void seen.push('now'));
    await leftOrRun(left, async () => void seen.push('later'));

    expect(seen).toEqual(['now']);
    expect(left).toHaveLength(1);
  });
});
