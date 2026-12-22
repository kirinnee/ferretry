import { expect, test } from 'bun:test';
import {
  handBackWords,
  leadFailedNote,
  leadHandOver,
  scheduledBrief,
  scheduledTitle,
  unitNextStep,
} from '../../../daemon/lib/work/start-scheduled.ts';
import { isWorkTask } from '../../../daemon/lib/work/to-scheduler.ts';
import { named } from '../../support/intent-world.ts';

const task = (...args: Parameters<typeof named>) => {
  const built = named(...args);
  if (!isWorkTask(built)) throw new Error('not a work task');
  return built;
};

test('the hand-over of a unit’s next step is STABLE for its key: it names the task and never its title', () => {
  const before = task('F7');
  const after = { ...task('F7'), title: 'Another title' };
  expect(unitNextStep(before)).toContain('&F7');
  expect(unitNextStep(after)).toBe(unitNextStep(before));
  expect(unitNextStep(before)).not.toContain(before.title);
});

test('the helper’s brief names the task and how to read it, and how it reports', () => {
  const brief = scheduledBrief(task('F1'), 'fy');
  expect(brief).toContain('task &F1');
  expect(brief).toContain('`fy task show F1`');
  expect(brief).toContain('`fy task note`');
  expect(brief).toContain('`fy signal done`');
  expect(scheduledTitle(task('F1'))).toBe('Work &F1');
});

test('the brief and the title are STABLE for a start key: nothing that changes with the task is in them', () => {
  const before = task('F1');
  const after = {
    ...task('F1', { spec: { version: 2, bytes: 4, markdown: 'a new spec' } }),
    title: 'Another title',
    summary: 'a summary',
    premise: 'because',
    context: 'around it',
    howToTest: 'run it',
  };
  expect(scheduledBrief(after, 'fy')).toBe(scheduledBrief(before, 'fy'));
  expect(scheduledTitle(after)).toBe(scheduledTitle(before));
  expect(scheduledBrief(before, 'fy')).not.toContain(before.title);
});

test('what a lead is told names the task and says what to do', () => {
  const one = task('F2');
  expect(leadHandOver(one)).toContain('&F2');
  expect(leadFailedNote(one)).toContain('deadline passed');
});

test('what a task handed back says', () => {
  expect(handBackWords('stopped', 'helper-1', 1)).toBe('helper-1 was stopped before it finished');
  expect(handBackWords('finished', null, 1)).toContain('its helper finished its work');
  expect(handBackWords('failed', 'helper-1', 4)).toContain('failed 4 times');
});
