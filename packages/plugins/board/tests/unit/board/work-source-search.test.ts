import { describe, expect, it } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
import { type BoardSearch, BoardWorkSource } from '../../../daemon/adapters/work-source.ts';
import { boardTask } from '../../support/board.ts';

const noBoard = { snapshot: async () => ({ cards: [], laneSets: new Map() }) };

const searching = (
  tasks: readonly Task[],
  hits = { ids: tasks.map(task => task.id), total: tasks.length, more: false },
) => {
  const calls: string[] = [];
  const port: BoardSearch = {
    find: async request => {
      calls.push(`find ${request.q}`);
      return hits;
    },
    tasks: async ids => {
      calls.push(`tasks ${ids.join(',')}`);
      return [...tasks].reverse();
    },
    laneSets: async projects => {
      calls.push(`laneSets ${projects.join(',')}`);
      return new Map();
    },
  };
  return { source: new BoardWorkSource(noBoard, port), calls };
};

describe('Board as an indexed work source', () => {
  it('should hold cards, and have no search without an index', () => {
    const source = new BoardWorkSource(noBoard);
    expect(source.holds).toBe('card');
    expect(source.search).toBeUndefined();
  });

  it('should answer the candidates of a search, best first, as the index ranked them', async () => {
    const { source, calls } = searching([boardTask({ id: 'F1', title: 'one' }), boardTask({ id: 'F2', title: 'two' })]);
    const answer = await source.search?.({ q: 'one', open: false, limit: 5 });
    expect(answer?.works.map(work => work.key)).toEqual(['card:F1', 'card:F2']);
    expect(answer).toMatchObject({ total: 2, more: false });
    expect(calls).toEqual(['find one', 'tasks F1,F2', `laneSets ${boardTask().projectId}`]);
  });

  it('should skip a task the index named and the store no longer holds, and carry the index’s "more"', async () => {
    const { source } = searching([boardTask({ id: 'F1', title: 'one' })], { ids: ['F9', 'F1'], total: 40, more: true });
    const answer = await source.search?.({ q: 'one', open: false, limit: 5 });
    expect(answer?.works.map(work => work.key)).toEqual(['card:F1']);
    expect(answer).toMatchObject({ total: 40, more: true });
  });
});
