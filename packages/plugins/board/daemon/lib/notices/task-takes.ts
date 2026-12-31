/**
 * "I HAVE IT", said of a task: `fy notice take F12` (docs/board.md "A ferret has it"). It is a note of that ferret in the task's story, and
 * whoever may write a note on the task may say it. How long it holds is judged where the task is read (`lib/board/have-it.ts`).
 */
import { HAVE_IT, type NoticeTakeResponse, standingTake, type Task, type TaskId, workLaneCategory, workLaneOfTask } from '../../../contract/index.ts';
import { type BoardCaller, BoardError } from '../board/index.ts';

type TaskTaken = NonNullable<NoticeTakeResponse['tasks']>[number];

/** Said again this soon it is the same word, and nothing more is written. */
const SAME_WORD_MS = 10 * 60_000;

export interface TaskTakesPorts {
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  readonly note: (id: TaskId, text: string, caller: BoardCaller) => Promise<unknown>;
  readonly nowMs: () => number;
}

export class TaskTakes {
  constructor(private readonly ports: TaskTakesPorts) {}

  async take(ids: readonly TaskId[], caller: BoardCaller): Promise<readonly TaskTaken[]> {
    if (caller.kind !== 'ferret')
      throw new BoardError('invalid', 'a ferret says that it has a task; give the task to one instead');
    const taken: TaskTaken[] = [];
    for (const id of new Set(ids)) taken.push({ id, is: await this.one(id, caller) });
    return taken;
  }

  private async one(id: TaskId, caller: Extract<BoardCaller, { kind: 'ferret' }>): Promise<TaskTaken['is']> {
    const task = await this.ports.get(id);
    if (task === undefined) return 'unknown';
    if (task.dropped !== null || workLaneCategory(workLaneOfTask(task)) === 'closed') return 'over';
    const last = standingTake(task.history);
    if (last?.by === caller.ferret && this.ports.nowMs() - Date.parse(last.at) < SAME_WORD_MS) return 'taken';
    try {
      await this.ports.note(id, HAVE_IT, caller);
      return 'taken';
    } catch (error) {
      // Not a task of its own, nor of a ferret below it.
      if (error instanceof BoardError && (error.code === 'forbidden' || error.code === 'not-found')) return 'unknown';
      throw error;
    }
  }
}
