import { describe, expect, test } from 'bun:test';
import { liveEffects, Recording } from '../../../daemon/lib/work/effects.ts';
import { named } from '../../support/work-plan-rig.ts';

describe('what a pass does to the board', () => {
  test('a live pass writes through the ports, wakes the readers and reads every row as it came', async () => {
    const calls: string[] = [];
    const effects = liveEffects({
      write: async (id, decide) => {
        calls.push(`write ${id}`);
        return (await decide(undefined)).result;
      },
      changed: tasks => calls.push(`changed ${tasks.length}`),
    });
    const rows = [named('F1')];
    expect(effects.seen(rows)).toBe(rows);
    expect(await effects.write('F1', async () => ({ task: null, result: 7 }))).toBe(7);
    effects.changed(rows);
    expect(calls).toEqual(['write F1', 'changed 1']);
  });

  test('a recording decides from the row it read, keeps what is written and gives it back to every later read, and wakes nobody', async () => {
    const recording = new Recording();
    const read = named('F1');
    const failed = named('F1', { stage: 'failed' });
    expect(recording.seen([read, named('F2')])).toEqual([read, named('F2')]);
    const decided: unknown[] = [];
    const committed: number[] = [];
    expect(
      await recording.write(
        'F1',
        async current => {
          decided.push(current);
          return { task: failed, result: 'wrote' };
        },
        { revision: 4, committed: revision => committed.push(revision) },
      ),
    ).toBe('wrote');
    expect(decided).toEqual([read]);
    expect(committed).toEqual([5]);
    // the next decision stands on the recorded row, and a read shows it in place of the stored one
    await recording.write('F1', async current => {
      decided.push(current);
      return { task: null, result: 'same' };
    });
    expect(decided[1]).toBe(failed);
    expect(recording.seen([read, named('F2')])[0]).toBe(failed);
    // a decision that writes nothing records nothing, and a write with no guard needs none
    await recording.write('F2', async () => ({ task: null, result: 'same' }), {
      revision: 9,
      committed: r => committed.push(r),
    });
    expect(committed).toEqual([5]);
    await recording.write('F3', async () => ({ task: named('F3'), result: 'wrote' }));
    expect(recording.changed()).toBeUndefined();
  });

  test('a recording that has read nothing decides a row it was never shown as absent', async () => {
    const seen: unknown[] = [];
    await new Recording().write('F1', async current => {
      seen.push(current);
      return { task: null, result: 'same' };
    });
    expect(seen).toEqual([undefined]);
  });

  test('a recorded write with a guard that names no revision counts from zero', async () => {
    const committed: number[] = [];
    await new Recording().write('F1', async () => ({ task: named('F1'), result: 1 }), {
      committed: revision => committed.push(revision),
    });
    expect(committed).toEqual([1]);
  });
});
