import { expect, it } from 'bun:test';
import { DaemonCallError } from '@ferretry/app';
import { isApplyConflict, lessonsErrorMessage } from '../../../app/src/api.ts';
import { fakeLessonsDaemon } from '../../support/app/lessons.ts';

it('knows an apply conflict from every other refusal, and says each as one sentence', async () => {
  const daemon = fakeLessonsDaemon();
  daemon.once('POST /v1/lessons/proposals/:id/apply', {
    refuse: { status: 409, code: 'apply_conflict', message: 'the file changed' },
  });
  const conflict = await daemon.connection.api
    .apply({ params: { id: 'lesson-a' }, body: { etag: 'etag-1' } })
    .catch((reason: unknown) => reason);
  expect(isApplyConflict(conflict)).toBe(true);
  expect(lessonsErrorMessage(conflict)).toBe('the file changed');
  expect(isApplyConflict(new DaemonCallError(409, 'scan_running', 'scan running'))).toBe(false);
  expect(isApplyConflict(new DaemonCallError(500, 'apply_conflict', 'x'))).toBe(false);
  expect(isApplyConflict(new Error('x'))).toBe(false);
  expect(lessonsErrorMessage('nope')).toBe('Lessons are unavailable on this daemon.');
});
