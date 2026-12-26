import { describe, expect, test } from 'bun:test';
import {
  DEFAULT_PROJECT_HISTORY_PAGE,
  MAX_PROJECT_HISTORY_PAGE,
  ProjectHistoryPageSchema,
  ProjectHistoryQuerySchema,
} from '../../../contract/index.ts';
import { PROJECT_ID, entry } from './fixtures.ts';

describe('the project-wide history query', () => {
  test('an empty query is every project, the first page, the default size', () => {
    expect(ProjectHistoryQuerySchema.parse({})).toEqual({ limit: DEFAULT_PROJECT_HISTORY_PAGE });
  });

  test('a topic is an ask id, however it is written', () => {
    for (const written of ['A12', '^A12', ' A12 ']) {
      expect(ProjectHistoryQuerySchema.parse({ topic: written }).topic).toBe('A12');
    }
  });

  test('a topic that is not an ask id is refused', () => {
    for (const written of ['F12', 'A', 'A0', '12', '^^A1', '!A12', '?A12']) {
      expect(ProjectHistoryQuerySchema.safeParse({ topic: written }).success).toBe(false);
    }
  });

  test('a project is a project id or unfiled, and nothing else', () => {
    expect(ProjectHistoryQuerySchema.parse({ project: PROJECT_ID }).project).toBe(PROJECT_ID);
    expect(ProjectHistoryQuerySchema.parse({ project: 'unfiled' }).project).toBe('unfiled');
    expect(ProjectHistoryQuerySchema.safeParse({ project: 'my-project' }).success).toBe(false);
  });

  test('a limit is a number or the digits of one, from 1 to the page cap', () => {
    expect(ProjectHistoryQuerySchema.parse({ limit: '7' }).limit).toBe(7);
    expect(ProjectHistoryQuerySchema.parse({ limit: 50 }).limit).toBe(50);
    for (const limit of ['0', '51', '-1', '1.5', 'many', '1234567890', MAX_PROJECT_HISTORY_PAGE + 1]) {
      expect(ProjectHistoryQuerySchema.safeParse({ limit }).success).toBe(false);
    }
  });

  test('a cursor is a bounded, non-empty text', () => {
    expect(ProjectHistoryQuerySchema.parse({ before: 'abc' }).before).toBe('abc');
    expect(ProjectHistoryQuerySchema.safeParse({ before: '' }).success).toBe(false);
    expect(ProjectHistoryQuerySchema.safeParse({ before: 'x'.repeat(513) }).success).toBe(false);
  });

  test('a field the query does not know is refused (strict)', () => {
    expect(ProjectHistoryQuerySchema.safeParse({ lane: 'plan' }).success).toBe(false);
  });
});

describe('the project-wide history page', () => {
  test('an entry carries its task, title, instant and the stored event, parsed', () => {
    const page = ProjectHistoryPageSchema.parse({
      v: 1,
      entries: [entry('F2', 1, '2026-12-19T10:00:00.000Z')],
      next: 'abc',
    });
    expect(page.entries[0]?.event.type).toBe('created');
    expect(page.next).toBe('abc');
  });

  test('an event this build cannot read, or an extra field, is refused', () => {
    const base = { v: 1, entries: [entry('F2', 1, '2026-12-19T10:00:00.000Z')], next: null };
    expect(ProjectHistoryPageSchema.safeParse(base).success).toBe(true);
    expect(
      ProjectHistoryPageSchema.safeParse({ ...base, entries: [{ ...base.entries[0], event: { type: 'nope' } }] })
        .success,
    ).toBe(false);
    expect(ProjectHistoryPageSchema.safeParse({ ...base, seq: 1 }).success).toBe(false);
    expect(ProjectHistoryPageSchema.safeParse({ ...base, next: '' }).success).toBe(false);
  });
});
