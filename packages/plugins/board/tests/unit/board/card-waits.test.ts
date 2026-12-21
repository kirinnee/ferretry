import { describe, expect, it } from 'bun:test';
import type { TaskView } from '../../../contract/index.ts';
import { cardWaits } from '../../../daemon/lib/board/card-waits.ts';
import { BoardService } from '../../../daemon/lib/board/service.ts';
import { BoardUnavailableError } from '../../../daemon/lib/board/errors.ts';
import { boardTask, lanes, MACHINE, MemoryBoardStore, NOW, PROJECT, world } from './support.ts';

describe('daemon card-wait snapshot', () => {
  it('keeps open dependencies and closed targets, without paging or re-reading targets', async () => {
    const target = boardTask({ id: 'F2', owner: 'blocker', laneId: 'closed' });
    const source = boardTask({ owner: 'waiter', dependsOn: [{ task: { id: 'F2' }, until: 'custom', since: NOW }] });
    const service = new BoardService(world({ store: new MemoryBoardStore([source, target]) }));
    const snapshot = await service.sweepBoard();
    const waits = cardWaits(snapshot);
    expect(waits).toHaveLength(1);
    expect(waits[0]?.card.id).toBe('F1');
    expect(waits[0]?.target.id).toBe('F2');
    expect(waits[0]?.target.owner).toBe('blocker');
    expect(waits[0]?.card.dependsOn[0]?.since).toBe(NOW);
  });
  it('excludes closed and dropped sources, freed waits, missing and foreign targets', () => {
    const view = (id: string, overrides: Partial<TaskView> = {}): TaskView =>
      ({
        ...boardTask({ id }),
        blockedBy: [{ id: 'F9' }],
        ...overrides,
      }) as TaskView;
    const target = view('F9', { blockedBy: [] });
    const valid = view('F1', { blockedBy: [{ id: 'F9', machineId: MACHINE }] });
    const views = [
      valid,
      target,
      view('F2', { laneId: 'closed' }),
      view('F3', { dropped: { at: NOW, reason: 'cancelled', by: { kind: 'owner' } } as never }),
      view('F4', { blockedBy: [] }),
      view('F5', { blockedBy: [{ id: 'F8' }] }),
      view('F6', { blockedBy: [{ id: 'F9', machineId: 'remote' }] }),
    ];
    expect(cardWaits({ views, laneSets: new Map([[PROJECT, lanes()]]), quarantined: [] })).toEqual([
      { card: valid, target },
    ]);
    expect(cardWaits({ views: [], laneSets: new Map(), quarantined: [] })).toEqual([]);
  });
  it('refuses an incomplete snapshot so repairing a card cannot reset a remembered wait', async () => {
    const service = new BoardService(world({ store: new MemoryBoardStore([], [{ id: 'F1' } as never]) }));
    const snapshot = await service.sweepBoard();
    expect(() => cardWaits(snapshot)).toThrow(BoardUnavailableError);
  });
});
