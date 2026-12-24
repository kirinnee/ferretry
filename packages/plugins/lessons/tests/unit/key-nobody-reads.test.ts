import { expect, test } from 'bun:test';
import { LESSONS_CONFIG } from '../../contract/index.ts';

test('lessons.yaml: maxMinersPerRun warns that nothing reads it', () => {
  const [note] = LESSONS_CONFIG.notes?.({ maxMinersPerRun: 2 }) ?? [];
  expect(note).toMatchObject({ message: expect.stringContaining('maxMinersPerRun is not in effect') });
  expect(LESSONS_CONFIG.notes?.({})).toEqual([]);
  expect(LESSONS_CONFIG.notes?.(null)).toEqual([]);
});
