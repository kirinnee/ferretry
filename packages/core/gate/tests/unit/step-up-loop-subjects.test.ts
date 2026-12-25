import { describe, expect, test } from 'bun:test';
import { STEP_UP_SUBJECTS } from '../../contract/index.ts';

const GOOD_TASKS = ['F12', 'B12', 'I3', 'C7'];

describe('z5: the money acts take any board task, not only a feature', () => {
  test.each(GOOD_TASKS)('%s: approve, extend and detach subjects are accepted', task => {
    expect(STEP_UP_SUBJECTS['approve-loop-money'].safeParse(`${task}:v3:usd25000000`).success).toBe(true);
    expect(STEP_UP_SUBJECTS['extend-loop-money'].safeParse(`${task}:g1:v3:usd25000000`).success).toBe(true);
    expect(
      STEP_UP_SUBJECTS['detach-loop-ferret'].safeParse(`${task}:g1:v3:usd25000000:ferret:invented-1`).success,
    ).toBe(true);
  });
  test('an id that is no board task is still refused (X12, F0, a tenth digit, a lower-case letter)', () => {
    for (const task of ['X12', 'F0', 'F1234567890', 'f12', 'C']) {
      expect(STEP_UP_SUBJECTS['approve-loop-money'].safeParse(`${task}:v3:usd25000000`).success, task).toBe(false);
      expect(STEP_UP_SUBJECTS['extend-loop-money'].safeParse(`${task}:g1:v3:usd25000000`).success, task).toBe(false);
      expect(STEP_UP_SUBJECTS['detach-loop-ferret'].safeParse(`${task}:g1:v3:usd25000000:ferret:x`).success, task).toBe(
        false,
      );
    }
  });
});
