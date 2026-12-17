import { describe, expect, test } from 'bun:test';
import type { Archivable } from '@ferretry/kernel/contract';
import type { Instant } from '@ferretry/std';
import { type TopicPruning, withTopics } from '../../../../daemon/lib/retention/topics-archivable.ts';

const base: Archivable = {
  kind: 'ask',
  due: async () => [{ id: 'A2', due: '2026-12-02T00:00:00.000Z' as Instant }],
  archive: async id => ({ done: true, ...(id === 'base' ? {} : {}) }),
  remove: async () => ({ done: false, why: 'refused', sentence: 'kept' }),
};

const wrap = (outcome: Awaited<ReturnType<TopicPruning['archiveTopic']>>, topic = true) => {
  const published: string[] = [];
  const calls: string[] = [];
  const archived: string[] = [];
  const pruning: TopicPruning = {
    dueTopics: async (cutoff, limit) => {
      calls.push(`due ${cutoff} ${limit}`);
      return [
        { id: 'A1', at: '2026-12-01T00:00:00.000Z', version: 1 },
        { id: 'A3', at: '2026-12-02T00:00:00.000Z', version: 1 },
      ];
    },
    isTopic: async () => topic,
    archiveTopic: async (id, cutoff) => {
      archived.push(`${id}@${cutoff}`);
      return outcome;
    },
  };
  const archivable = withTopics({ ...base, archive: async () => ({ done: true }) }, pruning, {
    changed: () => undefined,
    archived: ({ ask }) => void published.push(ask),
  });
  return { archivable, published, calls, archived };
};

describe('the topics the retention runner is offered', () => {
  test('are listed with the asks, oldest first and cut to the page', async () => {
    const { archivable, calls } = wrap('archived');
    const due = await archivable.due('archive', '2026-12-10T00:00:00.000Z' as Instant, 3);
    expect(due.map(row => row.id)).toEqual(['A1', 'A2', 'A3']);
    expect((await archivable.due('archive', '2026-12-10T00:00:00.000Z' as Instant, 2)).map(row => row.id)).toEqual([
      'A1',
      'A2',
    ]);
    expect(calls[0]).toBe('due 2026-12-10T00:00:00.000Z 3');
  });

  test('are never listed for deletion: nothing is deleted', async () => {
    const { archivable, calls } = wrap('archived');
    expect((await archivable.due('delete', '2026-12-10T00:00:00.000Z' as Instant, 5)).map(row => row.id)).toEqual([
      'A2',
    ]);
    expect(calls).toEqual([]);
    expect((await archivable.remove('A1')).done).toBe(false);
  });

  test('an ask that is not a topic is archived by the asks’ own rule', async () => {
    const { archivable, published } = wrap('archived', false);
    expect(await archivable.archive('A2')).toEqual({ done: true });
    expect(published).toEqual([]);
  });

  test('a topic is archived against the cutoff it was listed by; one this job never listed has none', async () => {
    const { archivable, archived } = wrap('in_use');
    await archivable.due('archive', '2026-12-10T00:00:00.000Z' as Instant, 3);
    await archivable.archive('A1');
    await archivable.archive('A9');
    expect(archived).toEqual(['A1@2026-12-10T00:00:00.000Z', 'A9@']);
  });

  test('a topic nothing runs on is archived and said so', async () => {
    const { archivable, published } = wrap('archived');
    expect(await archivable.archive('A1')).toEqual({ done: true });
    expect(published).toEqual(['A1']);
  });

  test('a topic archived already is done; one that is gone is refused', async () => {
    expect(await wrap('already').archivable.archive('A1')).toEqual({ done: true });
    expect(await wrap('gone').archivable.archive('A1')).toMatchObject({ done: false, why: 'gone' });
  });

  test('a topic with an open agenda or a task is in use (asked again in an hour)', async () => {
    expect(await wrap('in_use').archivable.archive('A1')).toMatchObject({ done: false, why: 'in_use' });
  });
});
