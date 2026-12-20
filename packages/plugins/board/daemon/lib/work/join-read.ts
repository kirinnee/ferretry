/** The join read: snapshot current facts once, derive a preview, write nothing. */
import type { Task, TaskId } from '../../../contract/index.ts';
import type { WorkJoinReport } from '../../../contract/work-join.ts';
import { isTerminalStage, phaseContextOf } from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import { joinIntent, type JoinTask, type JoinTrains } from './join.ts';
import { deriveUnits, unitTasksOf } from './units.ts';
import type { TrainBoard } from './trains-read.ts';

interface WorkJoinPorts {
  readonly board: (intent: TaskId) => Promise<TrainBoard>;
  readonly running: () => Promise<ReadonlySet<string>>;
  readonly now: () => string;
  readonly trains: (board: TrainBoard) => JoinTrains;
}

/** The stored triage/discovery record decides shaping; a stage typed by hand cannot bypass discovery. */
export const joinTasksOf = (tasks: readonly Task[], running: ReadonlySet<string>): readonly JoinTask[] => {
  const units = new Map(unitTasksOf(tasks.filter(task => task.dropped === null)).map(unit => [unit.id, unit]));
  return tasks.map((task): JoinTask => {
    const unit = units.get(task.id);
    if (unit === undefined)
      return {
        id: task.id,
        project: task.projectId,
        files: task.files,
        waitsOn: [],
        orderedBy: [],
        stage: 'triage',
        shaped: false,
        running: false,
      };
    const work = task.work;
    const triage = work?.triage;
    const shaped =
      triage !== undefined &&
      work?.spec !== undefined &&
      deriveUnits([unit]).length > 0 &&
      phaseContextOf(triage, {
        splits: false,
        hasProvenCheck: false,
        resumeTo: null,
        ...(work.discovery === undefined ? {} : { assumptions: work.discovery.assumptions }),
        discoveryOutcome: work.discovery?.outcome ?? null,
      }).discoveryCleared;
    return {
      ...unit,
      shaped,
      running: task.assignee !== null && running.has(task.assignee),
    };
  });
};

/** The intent tree follows local parent links only; cycles terminate and remote ids never capture local tasks. */
const intentMembers = (intent: TaskId, tasks: readonly Task[]): readonly TaskId[] => {
  const members = new Set([intent]);
  for (const id of members) {
    const parent = tasks.find(task => task.id === id);
    for (const task of tasks) {
      if (
        task.parent?.id === id &&
        (task.parent.machineId === undefined || task.parent.machineId === parent?.machineId)
      )
        members.add(task.id);
    }
  }
  return [...members].filter(
    id => id === intent || !isTerminalStage(tasks.find(task => task.id === id)?.work?.stage ?? 'triage'),
  );
};

export class WorkJoinRead {
  constructor(private readonly ports: WorkJoinPorts) {}

  async read(
    intent: TaskId,
    replaces: readonly TaskId[] = [],
    reason = 'This intent replaces the overlapping goal',
  ): Promise<WorkJoinReport> {
    const board = await this.ports.board(intent);
    const tasks = board.index.cards;
    const running = await this.ports.running();
    const impact = joinIntent(
      {
        intent,
        members: intentMembers(intent, tasks),
        tasks: joinTasksOf(tasks, running),
        replaces: replaces.map(task => ({ task, by: intent, source: 'spec', reason })),
      },
      this.ports.trains(board),
    );
    const ignored = replaces.filter(task => !impact.invalidations.some(item => item.task === task));
    if (impact.refused.length === 0 && ignored.length > 0)
      throw new BoardError(
        'invalid',
        `replacement tasks ${ignored.join(', ')} must be open work with claims overlapping this intent; check their goals and file claims`,
      );
    return { ...impact, at: this.ports.now() };
  }
}
