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

const CUTOFF = '2026-12-10T00:00:00.000Z' as Instant;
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
    archiveTopic: async (id, cutoff, version) => {
      archived.push(`${id}@${cutoff}#${version}`);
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

  test('every attempt carries the cutoff AND the version the job listed (r3 B ii): the runner retries without listing again', async () => {
    const { archivable, archived } = wrap('in_use');
    await archivable.due('archive', CUTOFF, 3);
    // the first attempt and the immediate retry the runner makes are the same listed topic
    await archivable.archive('A1');
    await archivable.archive('A1');
    expect(archived).toEqual([`A1@${CUTOFF}#1`, `A1@${CUTOFF}#1`]);
  });

  test('a topic this job never listed carries version 0, which no topic has, and no cutoff (r3 B ii)', async () => {
    const { archivable, archived } = wrap('in_use');
    expect(await archivable.archive('A9')).toMatchObject({ done: false, why: 'in_use' });
    expect(archived).toEqual(['A9@#0']);
  });

  test('a topic nothing runs on is archived and said so; it needs a new listing to be asked about again', async () => {
    const { archivable, published, archived } = wrap('archived');
    await archivable.due('archive', CUTOFF, 3);
    expect(await archivable.archive('A1')).toEqual({ done: true });
    expect(published).toEqual(['A1']);
    // listed once, archived once: the listing is spent and the next attempt carries version 0
    await archivable.archive('A1');
    expect(archived).toEqual([`A1@${CUTOFF}#1`, 'A1@#0']);
  });

  test('a topic archived already is done; one that is gone is refused', async () => {
    const already = wrap('already');
    await already.archivable.due('archive', CUTOFF, 3);
    expect(await already.archivable.archive('A1')).toEqual({ done: true });
    const gone = wrap('gone');
    await gone.archivable.due('archive', CUTOFF, 3);
    expect(await gone.archivable.archive('A1')).toMatchObject({ done: false, why: 'gone' });
  });

  test('a topic with an open agenda or a task is in use (asked again in an hour)', async () => {
    const used = wrap('in_use');
    await used.archivable.due('archive', CUTOFF, 3);
    expect(await used.archivable.archive('A1')).toMatchObject({ done: false, why: 'in_use' });
  });
});
