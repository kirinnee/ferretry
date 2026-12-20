/** Every dispatch effect crosses this gate AFTER its preparation: one whole snapshot, then the effective switch, then the effect. */
import { InstantSchema } from '@ferretry/std';
import { isWorkTask } from './to-scheduler.ts';
import { pastDeadline } from './deadline.ts';
import { isDeepStrictEqual } from 'node:util';
import type { RoundRole, Task, TaskId } from '../../../contract/index.ts';
import type { BoardIndex, WriteGuard } from '../board/index.ts';
import { openNonCardBlocks } from '../../../contract/index.ts';
import { unitStepsOf } from './unit-steps.ts';

export const ACT_REVISION = Symbol('work plan revision');

/** W2 eligibility and all roster holdings belong to the SAME guarded board revision. */
export interface WorkSnapshot {
  readonly tasks: readonly Task[];
  readonly index: BoardIndex;
  readonly revision: number;
  readonly dispatchMode?: 'off' | 'on';
  readonly eligible?: readonly Task[];
  readonly roles?: readonly RoundRole[];
  readonly live?: ReadonlySet<string>;
}

/** Scheduling facts only: point reads add spec text and store writes fold history into cached facts. Neither changes admission. */
export const sameDispatchTask = (left: Task | undefined, right: Task): boolean => {
  const facts = (task: Task | undefined): unknown => {
    if (task === undefined) return undefined;
    const { spec, ...work } = task.work ?? {};
    const { markdown: _markdown, ...summary } = spec ?? {};
    return JSON.parse(
      JSON.stringify({
        id: task.id,
        project: task.projectId,
        parent: task.parent,
        assignee: task.assignee,
        dropped: task.dropped,
        files: task.files,
        dependsOn: task.dependsOn,
        worldBlocks: task.worldBlocks,
        work,
        spec: summary,
      }),
    );
  };
  return isDeepStrictEqual(facts(left), facts(right));
};

export class ActGate {
  constructor(
    private readonly ports: {
      readonly enabled: () => boolean;
      readonly now?: () => string;
      readonly snapshot: (task: TaskId) => Promise<WorkSnapshot>;
    },
    private revision: number | undefined,
    private readonly refused: (task: TaskId, why: string) => void,
  ) {}

  /** The transaction also checks this counter: a write cannot commit on a snapshot that moved after the gate. */
  get guard(): WriteGuard {
    return {
      ...(this.revision === undefined ? {} : { revision: this.revision }),
      committed: revision => {
        this.revision = revision;
      },
    };
  }

  async act<T>(
    task: Task,
    effect: (snapshot: WorkSnapshot) => Promise<T>,
    carrier?: string,
    starting = false,
  ): Promise<T | undefined> {
    let snapshot: WorkSnapshot;
    try {
      snapshot = await this.ports.snapshot(task.id);
    } catch (error) {
      this.refused(task.id, 'the effect was held: ' + String(error instanceof Error ? error.message : error));
      return undefined;
    }
    let why: string | undefined;
    const current = snapshot.tasks.find(each => each.id === task.id);
    if (!this.ports.enabled()) why = 'dispatch off';
    else if (snapshot.eligible === undefined || snapshot.live === undefined || snapshot.roles === undefined)
      why = 'the complete W2 snapshot could not be read';
    else if (this.revision !== undefined && snapshot.revision !== this.revision)
      why = 'the board changed since the plan';
    else if (!sameDispatchTask(current, task)) why = 'the task changed before the effect';
    else if (task.work?.stage === 'work' && openNonCardBlocks(task).length > 0) why = 'the task has an open block';
    else if (
      isWorkTask(task) &&
      this.ports.now !== undefined &&
      pastDeadline(task, InstantSchema.parse(this.ports.now())) &&
      task.work.stage !== 'failed'
    )
      why = 'its deadline passed during preparation';
    else if (starting && task.assignee !== null && snapshot.live?.has(task.assignee)) why = 'its holder is live now';
    else if (carrier !== undefined || starting) {
      const steps = unitStepsOf(snapshot.eligible, snapshot.live ?? new Set(), {
        all: snapshot.tasks,
        roles: snapshot.roles ?? [],
      });
      if (carrier !== undefined && !steps.candidates.get(task.id)?.includes(carrier))
        why = 'its unit agent is no longer idle in this project';
      else if (steps.active.has(steps.units.get(task.id) ?? '')) why = 'its unit has a live worker now';
    }
    if (why !== undefined) {
      this.refused(task.id, `${why}: it is planned again next tick`);
      return undefined;
    }
    this.revision = snapshot.revision;
    // No asynchronous preparation belongs inside effect: it invokes the actual port immediately.
    return await effect(snapshot);
  }
}
