import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import {
  boardTaskArchivable,
  archiveStepsOnFerretArchive,
  type RetentionStore,
} from '../../../daemon/lib/retention/index.ts';
import { holdsFerretLive, isStepTask } from '../../../daemon/lib/steps/index.ts';

const NOW = '2026-12-20T12:00:00.000Z';

/** A store that answers what the test says, and records what it was asked. */
const fake = (over: Partial<RetentionStore> = {}) => {
  const asked: string[] = [];
  const store: RetentionStore = {
    dueToArchive: async (by, limit) => (asked.push(`archive<=${by}:${limit}`), [{ id: 'F1', at: 'a' }]),
    archiveCard: async ({ id }) => (asked.push(`archive ${id}`), 'archived'),
    dueToDelete: async (by, limit) => (asked.push(`delete<=${by}:${limit}`), [{ id: 'F2', at: 'b' }]),
    purgeEvents: async ({ id }) => (asked.push(`purge ${id}`), 0),
    archiveFerretSteps: async ({ ferret }) => (asked.push(`steps ${ferret}`), 3),
    reviveFerretSteps: async ({ ferret }) => (asked.push(`revive ${ferret}`), 2),
    ...over,
  };
  return { store, asked };
};

describe('the board as an Archivable of kind task', () => {
  test('offers what is due for each action, capped at 500, and nothing for a limit of 0', async () => {
    const { store, asked } = fake();
    const offer = boardTaskArchivable(store, () => NOW);

    expect(offer.kind).toBe('task');
    expect(await offer.due('archive', NOW as Instant, 9_999)).toEqual([{ id: 'F1', due: 'a' as Instant }]);
    expect(await offer.due('delete', NOW as Instant, 20)).toEqual([{ id: 'F2', due: 'b' as Instant }]);
    expect(await offer.due('delete', NOW as Instant, 0)).toEqual([]);
    expect(asked).toEqual([`archive<=${NOW}:500`, `delete<=${NOW}:20`]);
  });

  test('archives a closed card, accepts one already archived, and refuses an open or a missing card', async () => {
    const answers = ['archived', 'already', 'open', 'gone'] as const;
    let at = 0;
    const offer = boardTaskArchivable(fake({ archiveCard: async () => answers[at++] ?? 'gone' }).store, () => NOW);

    expect(await offer.archive('F1')).toEqual({ done: true });
    expect(await offer.archive('F1')).toEqual({ done: true });
    expect(await offer.archive('F2')).toMatchObject({ done: false, why: 'refused' });
    expect(await offer.archive('F3')).toMatchObject({ done: false, why: 'gone' });
  });

  test('removes history in 500-row transactions until a short one, and refuses a card not archived or gone', async () => {
    const rows = [500, 500, 12];
    const purged: number[] = [];
    const offer = boardTaskArchivable(
      fake({ purgeEvents: async () => (purged.push(1), rows.shift() ?? 0) }).store,
      () => NOW,
    );
    expect(await offer.remove('F1')).toEqual({ done: true });
    expect(purged).toHaveLength(3);

    const refusing = (answer: 'gone' | 'not_archived') =>
      boardTaskArchivable(fake({ purgeEvents: async () => answer }).store, () => NOW).remove('F1');
    expect(await refusing('gone')).toMatchObject({ done: false, why: 'gone' });
    expect(await refusing('not_archived')).toMatchObject({ done: false, why: 'not_archived' });
  });
});

describe("a ferret's archive", () => {
  const change = { ferret: 'f-a1', state: 'stopped', change: 'archived' };

  test("archives that ferret's steps on an archived change and on nothing else", async () => {
    const { store, asked } = fake();
    const observe = archiveStepsOnFerretArchive({ store, now: () => NOW });

    expect(await observe(change)).toBe(3);
    expect(await observe({ ...change, change: 'state' })).toBe(0);
    expect(await observe({ ...change, ferret: 'not a ferret id' })).toBe(0);
    expect(await observe(undefined)).toBe(0);
    expect(asked).toEqual(['steps f-a1']);
  });

  test('treats a removed ferret like an archived one and gives a revived ferret its open steps back', async () => {
    const { store, asked } = fake();
    const observe = archiveStepsOnFerretArchive({ store, now: () => NOW });

    expect(await observe({ ...change, change: 'removed' })).toBe(3);
    expect(await observe({ ...change, change: 'revived' })).toBe(2);
    expect(await observe({ ferret: 'not a ferret id', change: 'revived' })).toBe(0);
    expect(await observe({ ferret: 'f-a1', change: 7 })).toBe(0);
    expect(await observe('f-a1')).toBe(0);
    expect(asked).toEqual(['steps f-a1', 'revive f-a1']);
  });
});

describe('steps', () => {
  test('a private card is a step and never holds a ferret live; a public one does', () => {
    const person = { ask: { text: 'x', source: 'owner' }, askedBy: 'person', parent: null } as never;
    const agent = { ...(person as object), askedBy: 'agent' } as never;
    expect(isStepTask(agent)).toBe(true);
    expect(holdsFerretLive(agent)).toBe(false);
    expect(isStepTask(person)).toBe(false);
    expect(holdsFerretLive(person)).toBe(true);
  });

  test("a private task a person asked for is not a step: the owner's sub-card, a private ask, an older row by its source", () => {
    const base = { ask: { text: 'x', source: 'owner' }, parent: null, visibility: 'private' };
    const ownerSubCard = { ...base, askedBy: 'person', parent: { id: 'F1' } } as never;
    const oldRow = { ...base, askedBy: undefined, ask: { text: 'x', source: 'owner via lead jaeda' } } as never;
    const helper = { ...base, askedBy: undefined, ask: { text: 'x', source: 'session:lead' } } as never;
    expect(isStepTask(ownerSubCard)).toBe(false);
    expect(holdsFerretLive(ownerSubCard)).toBe(true);
    expect(isStepTask(oldRow)).toBe(false);
    expect(isStepTask(helper)).toBe(true);
    expect(holdsFerretLive(helper)).toBe(false);
  });
});
