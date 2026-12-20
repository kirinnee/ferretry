import { expect, test } from 'bun:test';
import {
  handBackWords,
  restartRefusedNote,
  leadFailedNote,
  leadHandBackNote,
  leadHandOver,
  leadPauseNote,
  resumeNote,
  scheduledBrief,
  scheduledTitle,
  startKeyOf,
} from '../../../daemon/lib/work/start-scheduled.ts';
import { isWorkTask } from '../../../daemon/lib/work/to-scheduler.ts';
import { named } from '../../support/dispatch-rig.ts';

const task = (...args: Parameters<typeof named>) => {
  const built = named(...args);
  if (!isWorkTask(built)) throw new Error('not a work task');
  return built;
};

test('a start is named by its task and how many times it was handed over', () => {
  expect(startKeyOf(task('F7'))).toBe('work:F7:0');
  expect(startKeyOf(task('F7', { starts: 3 }))).toBe('work:F7:3');
  expect(startKeyOf({ id: 'F7' })).toBe('work:F7:0');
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

test('what a lead and a paused helper are told names the task and says the session is never stopped', () => {
  const one = task('F2');
  expect(leadHandOver(one)).toContain('&F2');
  expect(leadPauseNote(one, 'F9')).toContain('emergency &F9');
  expect(leadPauseNote(one, 'F9')).toContain('Your session is not stopped');
  expect(leadFailedNote(one)).toContain('deadline passed');
  expect(resumeNote(one)).toContain('carry on with &F2');
});

test('what a task handed back says, and what the lead is told to do about it', () => {
  const one = task('F2');
  expect(handBackWords('paused', 'helper-1', 1, 'its pane is gone')).toBe(
    'helper-1 was paused for an emergency and could not be resumed (its pane is gone)',
  );
  expect(handBackWords('paused', null, 1)).toBe('its helper was paused for an emergency and could not be resumed');
  expect(handBackWords('stopped', 'helper-1', 1)).toBe('helper-1 was stopped by the owner');
  expect(handBackWords('finished', null, 1)).toContain('its helper finished its work');
  expect(handBackWords('failed', 'helper-1', 4)).toContain('failed 4 times');
  expect(handBackWords('rounds-stopped', 'helper-1', 1)).toBe(
    'the rounds of its task were stopped on purpose (by their lead, the owner or the Warden) while it was paused for an emergency, and the scheduler never undoes a stop',
  );
  expect(handBackWords('rounds-stopped', null, 1, 'ended by their own stop')).toContain('(ended by their own stop)');
  expect(restartRefusedNote(one, 'the spend limit is reached')).toBe(
    'A slot is free for &F2, which was paused for an emergency, and the scheduler could not start its rounds again: the spend limit is reached. Its helper stays stopped until they can: fix that and the scheduler tries again, or take the task back yourself.',
  );
  expect(leadHandBackNote(one, 'x')).toContain('Assign a helper to restart its rounds');
  expect(resumeNote(one)).toContain('start again as a fresh run');
});
