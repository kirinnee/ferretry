/** Two small rules of a join: which ferret ended for good, and where the open questions of a joined task stand. */
import { describe, expect, test } from 'bun:test';
import type { TaskId } from '../../../contract/index.ts';
import { followingAsks } from '../../../daemon/lib/board/merge/follow-asks.ts';

describe('open questions', () => {
  const asks = {
    mentioned: async () =>
      [
        { id: 'A1', cardId: 'F8' },
        { id: 'A2', cardId: 'F5' },
      ] as never,
  };
  test('stand on the end of the way, and where they were while nothing is joined', async () => {
    const on = async (ends: ReadonlyMap<TaskId, TaskId>) =>
      (await followingAsks(asks, async () => ends).mentioned()).map(each => each.cardId);
    expect(await on(new Map([['F8', 'F2']]))).toEqual(['F2', 'F5']);
    expect(await on(new Map())).toEqual(['F8', 'F5']);
  });
});
