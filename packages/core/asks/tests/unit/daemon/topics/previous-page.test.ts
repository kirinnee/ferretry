import { describe, expect, test } from 'bun:test';
import { previousAgenda } from '../../../../daemon/lib/topics/previous.ts';

const row = (document: Record<string, unknown>) =>
  [
    {
      v: 1,
      at: '2026-12-18T10:00:00.000Z',
      content_json: JSON.stringify({ title: 'T', why: 'W', context: 'C', document }),
    },
  ] as const;
const ASK = { id: 5, version: 2 } as never;
const BASE = { whereWeAre: 'Here', rounds: [], links: { tasks: [], artifacts: [] } };

describe('the previous read of an agenda carries the item page', () => {
  test('the stored page stands beside agenda, as on the current read', () => {
    const page = { v: 1, type: 'choice', leftOut: [], tabs: [], ticks: { round: 1, done: {} } };
    const read = previousAgenda(ASK, 1, row({ ...BASE, page }));
    expect(read?.page).toEqual(page as never);
    expect('page' in (read?.agenda ?? {})).toBe(false);
  });

  test('a version written without a page has no page key', () => {
    const read = previousAgenda(ASK, 1, row(BASE));
    expect(read).toBeDefined();
    expect('page' in (read ?? {})).toBe(false);
  });
});
