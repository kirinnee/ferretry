/** Snapshot and authenticated caller facts feed the read-only join simulation. */
import type { RoundRole, Task, TaskId } from '../../../contract/index.ts';
import type { WorkJoinReport, WorkJoinReplacement } from '../../../contract/work-join.ts';
import { type BoardCaller, type BoardStanding } from '../board/authority.ts';
import { requireStanding } from '../board/task-actions.ts';
import { BoardError, BoardUnavailableError } from '../board/errors.ts';
import { joinIntent, type JoinBoard, type JoinTrains } from './join.ts';

interface WorkJoinPorts {
  readonly board: (intent: TaskId) => Promise<JoinBoard>;
  readonly running: () => Promise<ReadonlySet<string>>;
  readonly roles: (live: ReadonlySet<string>) => Promise<readonly RoundRole[]>;
  readonly standing: (caller: BoardCaller, task: Task) => Promise<BoardStanding>;
  readonly now: () => string;
  readonly trains: JoinTrains;
}

export class WorkJoinRead {
  constructor(private readonly ports: WorkJoinPorts) {}

  async read(
    intent: TaskId,
    replaces: readonly TaskId[] = [],
    reason = 'This intent replaces the goal',
    caller?: BoardCaller,
  ): Promise<WorkJoinReport> {
    const at = this.ports.now();
    const board = await this.ports.board(intent);
    const marks: WorkJoinReplacement[] = [];
    for (const id of replaces) {
      const task = board.index.get({ id });
      if (task === undefined) throw new BoardError('not-found', `replacement task &${id} was not found`);
      if (caller === undefined)
        throw new BoardError('forbidden', 'replacement proposals need a verified lead or owner');
      const standing = await this.ports.standing(caller, task);
      requireStanding('replan', standing, task);
      marks.push({ task: id, by: intent, reason, source: standing === 'owner-human' ? 'owner' : 'lead' });
    }
    const live = await this.ports.running();
    let roles: readonly RoundRole[] = [];
    if (marks.length > 0) {
      try {
        roles = await this.ports.roles(live);
      } catch (error) {
        throw new BoardUnavailableError(
          `round roles unknown; replacement approval cannot be determined: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    const impact = await joinIntent(
      { intent, board, running: live, roles, replaces: marks, now: at },
      this.ports.trains,
    );
    return { ...impact, at };
  }
}
