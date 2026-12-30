/**
 * A DONE THAT IS KEPT: a lead said done while something still held the task (an open pull request, or a dependency that is not done). The done is recorded on the
 * task (`work.doneSignalledAt`) and ends it only when BOTH holds clear, so everything that can clear one asks the same question again: a PR merging or closing
 * (`github-moves`), and, here, every event that can free a dependency: the facts the board already reads (`targetEvents`: approved, built, proven, done,
 * released, merged), a drop, and the dependent's own `undepend`. What a done does is `lead-done.ts`.
 */
import type { Task, TaskId } from '../../../contract/index.ts';
import { isArchivedBoard } from '../board/archived.ts';
import { blockerDone, targetEvents } from '../board/graph.ts';
import type { BoardDiagnostics } from '../board/ports.ts';
import { queueMoved } from '../board/queue-view.ts';
import { heldThenFollowed } from '../board/section-followups.ts';
import { type BoardServiceDependencies, DEPENDENCY_SECTION, requireValidTask } from '../board/service.ts';
import { waitingOn } from './dependencies.ts';
import { isDoneKept, leadDone } from './lead-done.ts';
import { backAtWork } from './slot-wait.ts';
import type { WorkHost } from './stage-service.ts';

/**
 * Whether a write that left `task` as it is may have cleared a dependency a recorded done waits on: one of the events a
 * dependency is freed by has happened to it, it was dropped, or it is itself a task owing a done (its own dependency was
 * removed or freed). A task still being worked, with none of those, frees nothing, so a write of it asks no neighbour.
 */
export const mayFreeRecordedDone = (task: Task): boolean =>
  task.dropped !== null ||
  task.work.doneSignalledAt !== undefined ||
  Object.values(targetEvents(task)).some(happened => happened);

/** The tasks whose recorded done a write of `settled` may let finish: `settled` itself and every task of `around` that waits on it. */
export const doneAwaiting = (settled: Task, around: readonly Task[]): readonly Task[] =>
  around.filter(
    task => (task.id === settled.id || task.dependsOn.some(wait => wait.task.id === settled.id)) && isDoneKept(task),
  );

/** Whether `task` waits on `settled`, and what it waits for has happened to it. */
const waitedFor = (task: Task, settled: Task): boolean =>
  task.dependsOn.some(wait => wait.task.id === settled.id && blockerDone(settled, wait.until, undefined, wait.freedBy));

/** Finishes the recorded dones a settled write frees. */
export class RecordedDones {
  constructor(
    private readonly host: Pick<WorkHost, 'write' | 'settlePending' | 'settleAfterWrite' | 'afterWrite'>,
    private readonly ports: BoardServiceDependencies,
    private readonly warn: BoardDiagnostics['warn'],
  ) {}

  /**
   * `settled` was just written: asks the tasks owing a done (it, and the tasks waiting on it) whether they are free now.
   * Each is judged inside its own write, in the dependency section, by the rule `signalDone` applies (the live holds read there);
   * a task that finishes is told like any write, so a chain of them follows. Never fails the write that asked.
   */
  async settled(settled: Task): Promise<void> {
    if (!mayFreeRecordedDone(settled)) return;
    try {
      const around = await this.ports.store.neighbourhood(settled.id);
      // Whoever waited on just this may go on now: their leads are told at once.
      if (around.some(task => waitedFor(task, settled))) this.ports.waits?.();
      for (const owing of doneAwaiting(settled, around)) await this.finish(owing.id);
    } catch (error) {
      this.warn(
        `could not finish the recorded done of a task waiting on &${settled.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  /** One task judged and moved inside its own write. */
  private async finish(id: TaskId): Promise<void> {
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
          const waiting = await waitingOn(current, this.ports);
          const context = { now: this.ports.clock.now(), actor: { kind: 'daemon' } as const };
          const next = isDoneKept(stored) ? await leadDone(current, context, waiting, this.ports) : current;
          if (next === current) return { task: null, result: null };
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
