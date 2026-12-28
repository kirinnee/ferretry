/**
 * WHAT A TASK'S PAGE READS BESIDE THE TASK: the tasks under it (steps included, open or closed, whether or not the board shows them) and the
 * version its machine runs, which says whether a release the task shipped in is here yet.
 */
import { useMemo } from 'react';
import { type BoardFilters, NO_BOARD_FILTERS } from '../lib/board-model.ts';
import { taskPlaces } from '../lib/board-view.ts';
import type { TaskView } from '../../contract/index.ts';
import { type BoardMachine, useBoard } from './use-board.ts';
import type { DaemonBoardStore } from '../lib/board-store.ts';

const EVERY: BoardFilters = Object.freeze({ ...NO_BOARD_FILTERS, state: 'all' as const, agents: true });

export interface TaskFamily {
  readonly children: readonly { readonly task: TaskView; readonly laneName: string }[];
  readonly version: string | null;
}

export const useTaskFamily = (store: DaemonBoardStore, machine: BoardMachine, id: string): TaskFamily => {
  const { connection, name } = machine;
  const machines = useMemo<readonly BoardMachine[]>(() => [{ connection, name }], [connection, name]);
  const scope = useMemo(() => ({ parent: id }), [id]);
  const { model, machines: read } = useBoard(store, machines, EVERY, { beat: false, scope });
  const version = read[0]?.version ?? null;
  return useMemo(() => {
    const places = taskPlaces(model);
    return {
      children: model.cards
        .filter(row => row.task.id !== id)
        .map(row => ({ task: row.task, laneName: places.get(row.key)?.laneName ?? row.task.laneId })),
      version,
    };
  }, [model, id, version]);
};
