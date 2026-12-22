import { expect, test } from 'bun:test';
import { type Budget, makespan, predict, verdict } from './segment-budget.ts';

const budget: Budget = {
  targetMinutes: 10,
  judgeSeconds: 120,
  segments: { quick: { slots: 3, setupSeconds: 100, minutes: 12 }, int: { slots: 2, setupSeconds: 60, minutes: 11 } },
};

test('makespan deals longest first onto the slots and returns the busiest slot', () => {
  expect(makespan([300, 200, 200, 100], 2)).toBe(400);
  expect(makespan([50], 6)).toBe(50);
  expect(makespan([], 3)).toBe(0);
});

test("a segment is its slowest job: setup plus that job's groups on the slots", () => {
  const p = predict('int', budget.segments.int!, [
    { job: 'a', seconds: 300 },
    { job: 'a', seconds: 300 },
    { job: 'b', seconds: 500 },
    { job: 'b', seconds: 100 },
  ]);
  expect(p).toEqual({ segment: 'int', seconds: 560, job: 'b' });
});

test('over its minutes fails and names the segment and job; between the target and the ratchet only warns', () => {
  const over = verdict(budget, [{ segment: 'int', seconds: 11 * 60 + 1, job: 'c' }]);
  expect(over.failures[0]).toContain('int job c is predicted at 11.0 min');
  const warn = verdict(budget, [{ segment: 'quick', seconds: 10.5 * 60, job: 'a' }]);
  expect(warn.failures).toEqual([]);
  expect(warn.warnings[0]).toContain('0.5 over the 10 min target');
  expect(warn.totalSeconds).toBe(10.5 * 60 + 120);
});
