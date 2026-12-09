import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { FakeRetention } from '@ferretry/kernel/testing';
import { boardTaskArchivable, type RetentionStore } from '../../../daemon/lib/retention/index.ts';

const T = (ms: number): string => new Date(Date.UTC(2026, 11, 1) + ms).toISOString();

/** A store over rows `{ id, at }` that answers `due` the way the SQL does: `at <= cutoff`, oldest first, at most `limit`. */
const store = (rows: readonly { id: string; at: string }[]): RetentionStore => {
  const due = async (cutoff: string, limit: number) =>
    [...rows]
      .filter(row => row.at <= cutoff)
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(0, limit);
  return {
    dueToArchive: due,
    dueToDelete: due,
    archiveCard: async () => 'archived',
    purgeEvents: async () => 0,
    archiveFerretSteps: async () => 0,
    reviveFerretSteps: async () => 0,
  };
};

const rows = [
  { id: 'F3', at: T(3000) },
  { id: 'F1', at: T(1000) },
  { id: 'F2', at: T(2000) },
];

describe('the board offers its archive to the kernel', () => {
  test('offers one kind, task, for the board plugin, and a second offer of it is refused', () => {
    const retention = new FakeRetention();
    retention.portFor('board').offer(boardTaskArchivable(store(rows), () => T(0)));

    expect(retention.kinds()).toEqual(['task']);
    expect(retention.owners()).toEqual({ task: 'board' });
    expect(() => retention.portFor('other').offer(boardTaskArchivable(store(rows), () => T(0)))).toThrow();
  });

  test('withdraws the offer when the cancel it was given is called', () => {
    const retention = new FakeRetention();
    const cancel = retention.portFor('board').offer(boardTaskArchivable(store(rows), () => T(0)));
    cancel();
    expect(retention.kinds()).toEqual([]);
  });

  test('pages oldest first, never more than the limit, and never an item newer than the cutoff', async () => {
    const retention = new FakeRetention();
    retention.portFor('board').offer(boardTaskArchivable(store(rows), () => T(0)));

    expect((await retention.due('task', 'archive', T(3000) as Instant, 2)).map(item => item.id)).toEqual(['F1', 'F2']);
    expect((await retention.due('task', 'delete', T(3000) as Instant, 10)).map(item => item.id)).toEqual([
      'F1',
      'F2',
      'F3',
    ]);
    // An item 1 ms newer than the cutoff is not due.
    expect((await retention.due('task', 'archive', T(2999) as Instant, 10)).map(item => item.id)).toEqual(['F1', 'F2']);
    expect(await retention.due('task', 'delete', T(999) as Instant, 10)).toEqual([]);
  });

  test('passes the conformance check for both actions: the time is a cutoff, not now', async () => {
    const retention = new FakeRetention();
    retention.portFor('board').offer(boardTaskArchivable(store(rows), () => T(0)));

    await retention.dueHolds('task', 'archive', T(2000) as Instant);
    await retention.dueHolds('task', 'delete', T(2000) as Instant);
  });
});
