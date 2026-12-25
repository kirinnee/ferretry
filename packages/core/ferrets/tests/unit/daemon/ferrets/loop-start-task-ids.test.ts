import { describe, expect, test } from 'bun:test';
import { FERRET_TASK_ID_PATTERN } from '../../../../contract/ids.ts';
import { LoopRunMembershipSchema } from '../../../../contract/hooks/loop-start.hook.ts';

describe('z5: a loop ferret may start for any board task', () => {
  test.each(['F12', 'B12', 'I3', 'C7'])('%s is accepted as the task of a loop run', task => {
    expect(LoopRunMembershipSchema.safeParse({ task, generation: 1 }).success).toBe(true);
  });
  test('an id that is no board task is refused', () => {
    for (const task of ['X12', 'F0', 'F1234567890', 'f12', ''])
      expect(LoopRunMembershipSchema.safeParse({ task, generation: 1 }).success, task).toBe(false);
  });
  test('the hook agrees with the ids file, which cannot be imported there', () => {
    const accepts = (task: string): boolean => LoopRunMembershipSchema.safeParse({ task, generation: 1 }).success;
    for (const task of ['F1', 'B999999999', 'C0', 'I1234567890', 'Z1', 'F01', 'c1'])
      expect(accepts(task), task).toBe(FERRET_TASK_ID_PATTERN.test(task));
  });
});
