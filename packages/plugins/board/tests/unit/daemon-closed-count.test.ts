import { describe, expect, it } from 'bun:test';
import { closedCountQuery, readClosedCount } from '../../daemon/adapters/store/closed-count.ts';

const project = '00000000-0000-4000-8000-000000000001' as never;

describe('closedCountQuery', () => {
  it('names the count index and narrows on nothing for the whole machine', () => {
    const query = closedCountQuery({});

    expect(query.sql).toBe(
      "SELECT count(*) AS n FROM tasks INDEXED BY tasks_closed_count WHERE category = 'closed' AND dropped = 0 AND archived_at IS NULL LIMIT 1",
    );
    expect(query.params).toEqual([]);
  });

  it('binds each thing the scope narrows on, in the order of its clauses', () => {
    const query = closedCountQuery({ project, visibility: 'public', ferret: 's1', kind: 'bug' });

    expect(query.sql).toContain(
      'AND project = ? AND visibility = ? AND (owner = ? OR assignee = ?) AND substr(id, 1, 1) = ?',
    );
    expect(query.params).toEqual([project, 'public', 's1', 's1', 'B']);
  });
});

describe('readClosedCount', () => {
  const answering = (value: unknown) => ({ read: async () => ({ ok: true as const, value: value as never }) });

  it('answers the number counted, and 0 when no row came back', async () => {
    expect(await readClosedCount(answering([{ n: 7 }]), {})).toEqual({ ok: true, value: 7 });
    expect(await readClosedCount(answering([]), {})).toEqual({ ok: true, value: 0 });
  });

  it('answers the failure of the read as it is', async () => {
    const failure = { ok: false as const, error: { kind: 'timeout' as const } };

    expect(await readClosedCount({ read: async () => failure }, {})).toBe(failure);
  });
});
