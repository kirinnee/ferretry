/** The board's window verb as loops uses it (E14): the adapter over `BoardApi.work`, which holds no state and decides nothing. */
import type { BoardApi, TaskId, WindowEnd } from '@ferretry/plugin-board/contract';
import type { BoardTold, WindowBoard } from './window-ends.ts';

export const windowBoard = (board: () => BoardApi | undefined): WindowBoard => ({
  tell: async (task: string, end: WindowEnd): Promise<BoardTold> => {
    const current = board();
    // A board that is off is not a "no": the end is kept and the board is asked again (a run is never decided on an absence).
    if (current === undefined) throw new Error('the Board is not running');
    if (current.work === undefined) return { kind: 'unsupported' };
    const answer = await current.work.windowEnded(task as TaskId, end);
    return answer.ok ? { kind: 'told', answer: answer.value } : { kind: 'refused', reason: answer.error.message };
  },
});
