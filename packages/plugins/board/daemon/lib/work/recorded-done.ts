/**
 * A QUICK TASK'S RECORDED DONE: the helper said done while something still held the task (an open pull request, or a dependency
 * that is not done). The done is recorded on the task (`work.doneSignalledAt`) and finishes only when BOTH holds clear, so
 * everything that can clear one asks the same question again: a PR merging or closing (`github-moves`), and, here, every event
 * that can free a dependency: the facts the board already reads (`targetEvents`: approved, built, proven, done, released, merged),
 * a drop, and the dependent's own `undepend`.
 *
 * The pure rules live here; {@link RecordedDones} is the workflow the board service calls after every write.
 */
import type { Task, TaskId } from '../../../contract/index.ts';
import { isArchivedBoard } from '../board/archived.ts';
import { blockedBy, targetEvents } from '../board/graph.ts';
import type { BoardDiagnostics } from '../board/ports.ts';
import { queueMoved } from '../board/queue-view.ts';
import { heldThenFollowed } from '../board/section-followups.ts';
import { type BoardServiceDependencies, DEPENDENCY_SECTION, requireValidTask } from '../board/service.ts';
import { type TaskContext, withEvent } from '../board/task-actions.ts';
import { waitingOn } from './dependencies.ts';
import type { WorkHost } from './stage-service.ts';
import { quickDoneRecorded, quickFinish, quickRecordDone } from './quick-path.ts';
import { backAtWork } from './slot-wait.ts';

/** What the finishing of a quick task's done needs of its write: the clock and the actor, as the board's own events take them. */
type DoneContext = Pick<TaskContext, 'now' | 'actor' | 'index'>;

/**
 * A ferret signalled done (`noted` is the task with its note): a quick task that nothing holds is built and finished, one that an
 * open PR or an open dependency holds has the done recorded, and any other task is returned as it is. Total and pure.
 */
export const doneSignalled = (noted: Task, context: DoneContext, watching: boolean): Task => {
  const waiting = blockedBy(noted, context.index).map(ref => ({ ref }));
  const recorded = quickRecordDone(noted, context.now, watching, waiting);
  let finished = recorded === null ? noted : { ...noted, work: recorded };
  for (const step of quickFinish(noted, context.now, watching, waiting) ?? [])
    finished = withEvent(
      { ...finished, work: step.work, laneId: step.lane },
      { type: 'staged', from: step.from, to: step.to, reason: step.reason, lane: step.lane },
      context,
    );
  return finished;
};

/**
 * Whether a write that left `task` as it is may have cleared a dependency a recorded done waits on: one of the events a
 * dependency is freed by has happened to it, it was dropped, or it is itself a task owing a done (its own dependency was
 * removed or freed). A task still being worked, with none of those, frees nothing, so a write of it asks no neighbour.
 */
export const mayFreeRecordedDone = (task: Task): boolean =>
  task.dropped !== null ||
  task.work.doneSignalledAt !== undefined ||
  Object.values(targetEvents(task)).some(happened => happened);

/** The quick tasks whose recorded done a write of `settled` may let finish: `settled` itself and every task of `around` that waits on it. */
export const quickDoneAwaiting = (settled: Task, around: readonly Task[]): readonly Task[] =>
  around.filter(
    task =>
      (task.id === settled.id || task.dependsOn.some(wait => wait.task.id === settled.id)) && quickDoneRecorded(task),
  );

/** Finishes the recorded dones a settled write frees. */
export class RecordedDones {
  constructor(
    private readonly host: Pick<WorkHost, 'write' | 'settlePending' | 'settleAfterWrite' | 'afterWrite'>,
    private readonly ports: BoardServiceDependencies,
    private readonly warn: BoardDiagnostics['warn'],
  ) {}

  /**
   * `settled` was just written: asks the quick tasks owing a done (it, and the tasks waiting on it) whether they are free now.
   * Each is judged inside its own write, in the dependency section, by the rule `signalDone` applies (the live holds read there);
   * a task that finishes is told like any write, so a chain of them follows. Never fails the write that asked.
   */
  async settled(settled: Task): Promise<void> {
    if (!mayFreeRecordedDone(settled)) return;
    try {
      const watching = this.ports.githubWatching?.() ?? true;
      const around = await this.ports.store.neighbourhood(settled.id);
      for (const owing of quickDoneAwaiting(settled, around)) await this.finish(owing.id, watching);
    } catch (error) {
      this.warn(
        `could not finish the recorded done of a task waiting on &${settled.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** The owner has the result of the quick task `id` and its ferret said no done: it ends as with one (an open pull request or dependency records it there). */
  async told(id: TaskId): Promise<void> {
    await this.finish(id, this.ports.githubWatching?.() ?? true, 'the owner has the result');
  }

  /** One quick task judged and moved inside its own write; `told`: why it ends without its ferret's word; a done that something holds is recorded on it then. */
  private async finish(id: TaskId, watching: boolean, told?: string): Promise<void> {
    let before: Task | undefined;
    const finished = await heldThenFollowed(this.ports.serial, DEPENDENCY_SECTION, async follow => {
      await this.host.settlePending(follow);
      return await this.host.write<Task | null>(
        id,
        async stored => {
          before = stored;
          if (stored === undefined || (await isArchivedBoard(this.ports.archived, stored.projectId)))
            return { task: null, result: null };
          const current = backAtWork(stored);
          // Nobody else has looked at it: the owner is asked, and only his answer ends it.
          if ((await this.ports.unseen?.(current)) === true) return { task: null, result: null };
          const now = this.ports.clock.now();
          const waiting = await waitingOn(current, this.ports);
          const steps = quickFinish(current, now, watching, waiting);
          const recorded =
            steps === null && told !== undefined ? quickRecordDone(current, now, watching, waiting) : null;
          if (steps === null && recorded === null) return { task: null, result: null };
          let next = recorded === null ? current : { ...current, work: recorded };
          for (const step of steps ?? [])
            next = withEvent(
              { ...next, work: step.work, laneId: step.lane },
              { type: 'staged', from: step.from, to: step.to, reason: told ?? step.reason, lane: step.lane },
              { now, actor: { kind: 'daemon' } },
            );
          const ended = requireValidTask(next);
          return { task: ended, result: ended };
        },
        undefined,
        { archived: 'maintain' },
        true,
      );
    });
    if (finished === null) return;
    if (queueMoved(before, finished)) await this.host.settleAfterWrite();
    await this.host.afterWrite({ kind: 'daemon' }, finished, [finished.projectId]);
  }
}
