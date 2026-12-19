import { describe, expect, it } from 'bun:test';
import { deadlineIn } from '@ferretry/std';
import type { LaneSet } from '../../../contract/index.ts';
import type { TaskHit } from '../../../daemon/adapters/store/task-search.ts';
import { type BoardSearch, BoardWorkSource, candidateWork } from '../../../daemon/adapters/work-source.ts';
import { boardTask } from '../../support/board.ts';

const noBoard = { snapshot: async () => ({ cards: [], laneSets: new Map() }) };

const row = (over: Partial<TaskHit> = {}): TaskHit => ({
  relevance: 3,
  id: 'F1',
  project: 'p1',
  lane: 'doing',
  category: 'active',
  dropped: 0,
  owner: 'lead',
  title: 'one',
  summary: 'sum',
  updated_at: '2026-12-01T10:00:00.000Z',
  ...over,
});

const searching = (
  rows: readonly TaskHit[],
  hits = { rows, more: false, partial: false },
  laneSets: BoardSearch['laneSets'] = async () => new Map(),
) => {
  const calls: string[] = [];
  const requests: unknown[] = [];
  const port: BoardSearch = {
    find: async request => {
      calls.push(`find ${request.q}`);
      requests.push(request);
      return hits;
    },
    laneSets: async projects => {
      calls.push(`laneSets ${projects.join(',')}`);
      return await laneSets(projects);
    },
    excerpts: async ids => {
      calls.push(`excerpts ${ids.join(',')}`);
      return new Map(
        ids
          .filter(id => id !== 'F9')
          .map(id => [
            id,
            { id, ftitle: `title ${id}`, fsummary: 'around summary', fbody: `around ${id}`, fnotes: 'around notes' },
          ]),
      );
    },
  };
  return { source: new BoardWorkSource(noBoard, port), calls, requests };
};
const ask = { q: 'one', state: 'all', limit: 5, deadline: deadlineIn(5_000) } as const;

describe('Board as an indexed work source', () => {
  it('should hold cards, and have no search without an index', () => {
    const source = new BoardWorkSource(noBoard);
    expect(source.holds).toBe('card');
    expect(source.search).toBeUndefined();
    expect(source.excerpts).toBeUndefined();
  });

  it('should read the excerpts of a page from the index, and leave out a task whose excerpt was not read', async () => {
    const { source, calls } = searching([row({ id: 'F1' })]);
    const excerpts = await source.excerpts?.({ ids: ['F1', 'F9'], q: 'one', deadline: deadlineIn(5_000) });
    expect(excerpts).toEqual(
      new Map([
        [
          'F1',
          [
            ['title', 'title F1'],
            ['summary', 'around summary'],
            ['body', 'around F1'],
            ['note', 'around notes'],
          ],
        ],
      ]),
    );
    expect(calls).toContain('excerpts F1,F9');
  });

  it('should carry what the index says of itself: building, with nothing read and nothing hydrated', async () => {
    const { source, calls } = searching([], { rows: [], more: false, partial: true, building: true } as never);
    expect(await source.search?.(ask)).toEqual({ works: [], more: false, partial: true, building: true });
    expect(calls).toEqual(['find one', 'laneSets ']);
  });

  it('should answer the candidates of a search, best first, from the rows the index read: nothing is hydrated', async () => {
    const { source, calls } = searching([row({ id: 'F1' }), row({ id: 'F2', title: 'two' })]);
    const answer = await source.search?.(ask);
    expect(answer?.works.map(ranked => ranked.work.key)).toEqual(['card:F1', 'card:F2']);
    expect(answer?.works.map(ranked => ranked.relevance)).toEqual([3, 3]);
    expect(answer).toMatchObject({ more: false, partial: false });
    expect(calls).toEqual(['find one', 'laneSets p1']);
  });

  it('should carry the index’s "more" and "partial", and every filter, to the store', async () => {
    const { source, requests } = searching([row()], { rows: [row()], more: true, partial: true });
    const answer = await source.search?.({
      ...ask,
      state: 'closed',
      closedSince: '2026-01-01T00:00:00.000Z',
      olderOnly: true,
      named: 'F1',
      project: 'p1',
      topic: 'lead/A7',
    });
    expect(answer).toMatchObject({ more: true, partial: true });
    expect(requests[0]).toMatchObject({
      state: 'closed',
      closedSince: '2026-01-01T00:00:00.000Z',
      olderOnly: true,
      named: 'F1',
      project: 'p1',
      topic: 'lead/A7',
      limit: 5,
    });
  });

  it('should await lane names inside the store call bounded by the service', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const { source } = searching([row()], undefined, async () => {
      entered.resolve();
      await release.promise;
      return new Map();
    });
    const response = source.search?.(ask);
    await entered.promise;
    release.resolve();
    expect((await response)?.works.map(ranked => ranked.work.identity.standing)).toEqual(['doing']);
  });
});

describe('a task the index found, as work', () => {
  it('should carry an exact id as named', async () => {
    const { source } = searching([row({ named: true }), row({ id: 'F2' })]);
    const answer = await source.search?.(ask);
    expect(answer?.works.map(ranked => ranked.named)).toEqual([true, undefined]);
  });

  const lanes = { lanes: [{ id: 'doing', name: 'In progress', category: 'active' }] } as unknown as LaneSet;

  it('should read its standing from its lane and its state from the stored row', () => {
    const work = candidateWork(row(), lanes);
    expect(work.identity).toMatchObject({
      kind: 'card',
      id: 'F1',
      project: 'p1',
      ferret: 'lead',
      state: 'open',
      standing: 'In progress',
    });
    expect(work.fields.map(([field]) => field)).toEqual(['id', 'title', 'summary']);
    expect(candidateWork(row({ category: 'closed' }), lanes).identity.state).toBe('closed');
    expect(candidateWork(row({ dropped: 1 }), lanes).identity).toMatchObject({ state: 'dropped', standing: 'Dropped' });
  });

  it('should carry the row’s update time as the ONE instant: the window and the answer both read it', () => {
    const work = candidateWork(row({ updated_at: '2026-10-29T00:00:00.000Z' }), undefined);
    expect(work.updatedAtMs).toBe(Date.parse('2026-10-29T00:00:00.000Z'));
    expect(work.identity.updatedAt as string).toBe('2026-10-29T00:00:00.000Z');
    expect(work.identity.standing).toBe('doing');
  });

  it('should list the board as before for the related check', async () => {
    const task = boardTask({ id: 'F1', title: 'one' });
    const source = new BoardWorkSource({ snapshot: async () => ({ cards: [task], laneSets: new Map() }) });
    expect((await source.list()).map(work => work.key)).toEqual(['card:F1']);
  });
});
