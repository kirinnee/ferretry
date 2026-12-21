import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { FakeRetention } from '@ferretry/kernel/testing';
import { type AsksRetentionStore, asksArchivable, RETENTION_PAGE } from '../../../../daemon/lib/retention/index.ts';

const T = (ms: number): string => new Date(Date.UTC(2026, 11, 1) + ms).toISOString();

/** A store over closed asks `{ id, at }` that answers `due` the way the SQL does: `at <= cutoff`, oldest first, at most `limit`. */
const store = (
  rows: readonly { id: string; at: string }[],
  calls: string[] = [],
  versions: (number | undefined)[] = [],
): AsksRetentionStore => ({
  dueToArchive: async (cutoff, limit) => {
    calls.push(`due ${limit}`);
    return [...rows]
      .filter(row => row.at <= cutoff)
      .sort((a, b) => a.at.localeCompare(b.at))
      .slice(0, limit)
      .map(row => ({ ...row, version: 3 }));
  },
  archive: async ({ id, version }) => {
    versions.push(version);
    calls.push(`archive ${id}`);
    // the store archives only an ask whose version is the one the job listed (3), as the real update does
    if (version !== 3 && !['A9', 'A8', 'A7'].includes(id)) return { result: 'moved' };
    return id === 'A9'
      ? { result: 'open' }
      : id === 'A8'
        ? { result: 'gone' }
        : id === 'A7'
          ? { result: 'already' }
          : id === 'A5'
            ? { result: 'moved' }
            : id === 'A6'
              ? { result: 'archived' }
              : { result: 'archived', ferret: 'f1' };
  },
});
const deps = (rows: Parameters<typeof store>[0], calls?: string[], versions?: (number | undefined)[]) => {
  const published: string[] = [];
  return {
    published,
    deps: {
      store: store(rows, calls, versions),
      publish: {
        changed: ({ ask }: { ask: string }) => void published.push(`changed ${ask}`),
        archived: ({ ask, ferret }: { ask: string; ferret?: string }) =>
          void published.push(`archived ${ask} ${ferret ?? '-'}`),
      },
    },
  };
};
const rows = [
  { id: 'A3', at: T(3000) },
  { id: 'A1', at: T(1000) },
  { id: 'A2', at: T(2000) },
];

describe('asks offer their archive to the kernel', () => {
  test('one kind, ask, for the asks plugin; a second offer is refused; the cancel withdraws it', () => {
    const retention = new FakeRetention();
    const cancel = retention.portFor('asks').offer(asksArchivable(deps(rows).deps as never));
    expect(retention.owners()).toEqual({ ask: 'asks' });
    expect(() => retention.portFor('other').offer(asksArchivable(deps(rows).deps as never))).toThrow();
    cancel();
    expect(retention.kinds()).toEqual([]);
  });

  test('due: oldest first, never past the limit, never an ask newer than the cutoff, and the page is bounded', async () => {
    const retention = new FakeRetention();
    const calls: string[] = [];
    retention.portFor('asks').offer(asksArchivable(deps(rows, calls).deps as never));
    expect((await retention.due('ask', 'archive', T(3000) as Instant, 2)).map(item => item.id)).toEqual(['A1', 'A2']);
    expect((await retention.due('ask', 'archive', T(2999) as Instant, 10)).map(item => item.id)).toEqual(['A1', 'A2']);
    expect(await retention.due('ask', 'archive', T(3000) as Instant, 0)).toEqual([]);
    await retention.due('ask', 'archive', T(3000) as Instant, 100_000);
    expect(calls.at(-1)).toBe(`due ${RETENTION_PAGE}`);
    await retention.dueHolds('ask', 'archive', T(2000) as Instant);
  });

  test('delete is off: nothing is ever due for it and a remove is refused, whatever the age', async () => {
    const retention = new FakeRetention();
    retention.portFor('asks').offer(asksArchivable(deps(rows).deps as never));
    expect(await retention.due('ask', 'delete', T(99_999_999_999) as Instant, 100)).toEqual([]);
    expect(await retention.remove('ask', 'A1')).toMatchObject({ done: false, why: 'refused' });
  });

  test('archive: a real one publishes a change and an archived event once; open is refused; unknown is gone', async () => {
    const retention = new FakeRetention();
    const world = deps([...rows, ...[9, 8, 7, 6].map(n => ({ id: `A${n}`, at: T(n) }))]);
    retention.portFor('asks').offer(asksArchivable(world.deps as never));
    await retention.due('ask', 'archive', T(3000) as Instant, 100);
    expect(await retention.archive('ask', 'A1')).toEqual({ done: true });
    expect(world.published).toEqual(['changed A1', 'archived A1 f1']);
    expect(await retention.archive('ask', 'A9')).toMatchObject({ done: false, why: 'refused' });
    expect(await retention.archive('ask', 'A8')).toMatchObject({ done: false, why: 'gone' });
    expect(world.published).toHaveLength(2);
    // Archived before: done, and nothing is published again. An ask no ferret raised carries no ferret.
    expect(await retention.archive('ask', 'A7')).toEqual({ done: true });
    expect(world.published).toHaveLength(2);
    expect(await retention.archive('ask', 'A6')).toEqual({ done: true });
    expect(world.published.slice(2)).toEqual(['changed A6', 'archived A6 -']);
  });

  test('every archive attempt carries the version the job listed the ask at (GPT 7, r3 B ii); a moved ask needs a new listing', async () => {
    const retention = new FakeRetention();
    const versions: (number | undefined)[] = [];
    const more = [...rows, { id: 'A5', at: T(5) }];
    retention.portFor('asks').offer(asksArchivable(deps(more, [], versions).deps as never));
    await retention.due('ask', 'archive', T(3000) as Instant, 10);
    // the store answers `moved` for A5: the retry the runner makes at once carries the SAME listed version, and is moved again
    expect(await retention.archive('ask', 'A5')).toMatchObject({ done: false, why: 'in_use' });
    expect(await retention.archive('ask', 'A5')).toMatchObject({ done: false, why: 'in_use' });
    expect(versions).toEqual([3, 3]);
    // done: the listing is spent, and an ask that was never listed (or listed once and archived) carries version 0, which no ask has
    expect(await retention.archive('ask', 'A1')).toEqual({ done: true });
    expect(await retention.archive('ask', 'A1')).toMatchObject({ done: false, why: 'in_use' });
    expect(await retention.archive('ask', 'A4')).toMatchObject({ done: false, why: 'in_use' });
    expect(versions).toEqual([3, 3, 3, 0, 0]);
  });
});
