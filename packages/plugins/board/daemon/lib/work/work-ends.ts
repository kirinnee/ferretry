/**
 * BUILT GOES ON TO DONE BY ITSELF (docs/board.md "The status moves by itself") where nothing is left to prove: the plan names no `Proven check` and every
 * pull request of the task is merged into the branch it is for. Looked at on the Board's clock, so a merge that comes after the work was called built counts too.
 *
 * It stays at built, for a person or its ferret: with nothing merged (the change may wait for "Commit it"), with a proof to come or running, one of the four
 * (sign-in, money, deleting, going live: a merge is not the proof of those), nobody else having looked at it, something it waits on, and where a PERSON put it
 * there. A quick task ends with its ferret's done.
 */
import { type Task, type TaskId, workLaneOfTask } from '../../../contract/index.ts';
import { type TaskContext, withEvent } from '../board/task-actions.ts';
import type { Waiting } from './dependencies.ts';
import { isMergedIn } from './github-moves.ts';
import { fourAtTheEnd } from './never-tiny.ts';
import { isQuick } from './quick-path.ts';
import type { ReviewStanding } from './review-gate.ts';
import { hasProvenCheck } from './spec-facts.ts';
import { stagedWork } from './stage-rules.ts';

const REASON = 'every pull request is merged, and the plan asks for no proof after it';

/** Whether a built task has nothing left to prove, by what stands on it. */
export const mayEnd = (task: Task): boolean => {
  const { work } = task;
  if (task.dropped !== null || work.kind !== 'make' || work.stage !== 'built' || isQuick(task)) return false;
  if (work.ownerHold !== undefined || work.proof !== undefined || hasProvenCheck(work.spec?.markdown)) return false;
  if (fourAtTheEnd(task) !== undefined || !isMergedIn(task)) return false;
  const last = task.history.findLast(event => event.type === 'staged');
  return last?.type === 'staged' && last.to === 'built' && last.actor.kind !== 'owner';
};

/** Whether somebody looked, or nobody had to. */
const looked = (standing: ReviewStanding): boolean =>
  standing.kind === 'off' ||
  standing.kind === 'no-loop' ||
  standing.kind === 'passed' ||
  (standing.kind === 'merge-built' && standing.merged);

/** The task at done, or `null` where it stays. */
export const ended = (
  task: Task,
  context: Pick<TaskContext, 'now' | 'actor'>,
  waiting: readonly Waiting[],
): Task | null => {
  if (!mayEnd(task)) return null;
  const moved = stagedWork(task, { stage: 'done', reason: REASON }, context.now, waiting);
  if (!moved.ok) return null;
  const { work, from, to } = moved.value;
  const lane = workLaneOfTask({ work, assignee: task.assignee });
  return withEvent({ ...task, work, laneId: lane }, { type: 'staged', from, to, reason: REASON, lane }, context);
};

export interface WorkEndsPorts {
  readonly now: () => string;
  /** The open tasks as the Board lists them, and one task whole. */
  readonly tasks: () => Promise<readonly Task[]>;
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  readonly standing: (task: Task) => Promise<ReviewStanding>;
  readonly waiting: (task: Task) => Promise<readonly Waiting[]>;
  /** One write of the Board itself: `next` is asked of the task as it is stored then; `null` writes nothing. */
  readonly write: (id: TaskId, next: (task: Task) => Task | null) => Promise<void>;
  readonly warn: (message: string) => void;
}

export class WorkEnds {
  constructor(private readonly ports: WorkEndsPorts) {}

  /** Never rejects: one task that cannot be read stops none of the others. */
  async tick(): Promise<void> {
    try {
      for (const listed of await this.ports.tasks())
        if (listed.dropped === null && listed.work.kind === 'make' && listed.work.stage === 'built')
          await this.look(listed.id).catch((error: unknown) => this.say(listed.id, error));
    } catch (error) {
      this.say('the built tasks', error);
    }
  }

  private async look(id: TaskId): Promise<void> {
    const task = await this.ports.get(id);
    if (task === undefined || !mayEnd(task) || !looked(await this.ports.standing(task))) return;
    const waiting = await this.ports.waiting(task);
    await this.ports.write(id, held => ended(held, { now: this.ports.now(), actor: { kind: 'daemon' } }, waiting));
  }

  private say(what: string, error: unknown): void {
    this.ports.warn(`whether ${what} is done was not seen: ${error instanceof Error ? error.message : String(error)}`);
  }
}
