import { expect, test } from 'bun:test';
import {
  leadFailedNote,
  leadHandOver,
  leadPauseNote,
  resumeNote,
  scheduledBrief,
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

test('the helper’s brief says what it was given, who leads it and how it reports, and only the parts the task has', () => {
  const bare = scheduledBrief(task('F1'), 'lead-1', 'fy');
  expect(bare).toContain('task &F1 (find-out): Board store');
  expect(bare).toContain('Your lead is lead-1');
  expect(bare).toContain('The ask, verbatim (owner):\nbuild the board');
  expect(bare).toContain('`fy task note`');
  expect(bare).not.toContain('The approved spec');
  expect(bare).not.toContain('Why it exists');
  const full = scheduledBrief(
    {
      ...task('F1', { spec: { version: 1, bytes: 4, markdown: 'spec' } }),
      summary: 'a summary',
      premise: 'because',
      context: 'around it',
      howToTest: 'run it',
    },
    'lead-1',
    'fy',
  );
  for (const part of [
    'Summary:\na summary',
    'Why it exists:\nbecause',
    'Context:\naround it',
    'How to test:\nrun it',
    'The approved spec:\nspec',
  ])
    expect(full).toContain(part);
});

test('what a lead and a paused helper are told names the task and says the session is never stopped', () => {
  const one = task('F2');
  expect(leadHandOver(one)).toContain('&F2');
  expect(leadPauseNote(one, 'F9')).toContain('emergency &F9');
  expect(leadPauseNote(one, 'F9')).toContain('Your session is not stopped');
  expect(leadFailedNote(one)).toContain('deadline passed');
  expect(resumeNote(one)).toContain('carry on with &F2');
});
