/**
 * BUILT WITH NOTHING LEFT TO PROVE (docs/board.md "Only a lead moves a task"): the plan names no `Proven check` and every pull request of the task is merged into
 * the branch it is for. Its lead is told so once, in one line, and says done itself. Looked at on the Board's clock, so a merge that comes after the work was
 * called built counts too.
 *
 * Nothing is said of a task that waits for a person or its ferret: with nothing merged (the change may wait for "Commit it"), with a proof to come or running, one of the four
 * (sign-in, money, deleting, going live: a merge is not the proof of those), nobody else having looked at it, something it waits on, an item about it that
 * still wants an answer of the owner's (one that only wants to be read stays open on the agenda and holds nothing), and where a PERSON put it
 * there or it was stepped back from done, and with checks that were red at the merge. A tiny task ends with its lead's done. A pull request closed without a merge is let go, as everywhere.
 *
 * It asks GitHub nothing: it reads what the watcher has kept. A change that was taken back is seen only when that pull request is the task's too.
 */
import { livePrs, prHistory, type Task, type TaskId, taskRevision } from '../../../contract/index.ts';
import type { Waiting } from './dependencies.ts';
import { isMergedIn } from './github-moves.ts';
import { fourAtTheEnd } from './never-tiny.ts';
import { isQuick, prStillOpen } from './quick-path.ts';
import type { ReviewStanding } from './review-gate.ts';
import { hasProvenCheck } from './spec-facts.ts';

/** Whether a built task has nothing left to prove, by what stands on it. */
const mayEnd = (task: Task): boolean => {
  const { work } = task;
  if (task.dropped !== null || work.kind !== 'make' || work.stage !== 'built' || isQuick(task)) return false;
  if (work.ownerHold !== undefined || work.proof !== undefined || hasProvenCheck(work.spec?.markdown)) return false;
  if (fourAtTheEnd(task) !== undefined || !isMergedIn(task)) return false;
  // Merged with red checks: called built by hand, and that is as far as it goes alone.
  if (livePrs(task).some(pr => pr.state === 'merged' && pr.checks === 'failing')) return false;
  const last = task.history.findLast(event => event.type === 'staged');
  return (
    last?.type === 'staged' &&
    last.to === 'built' &&
    last.from !== 'done' &&
    last.from !== 'proven' &&
    last.actor.kind !== 'owner'
  );
};

/** Whether the row of a list is worth reading the task for: the pull requests alone say that most are not. */
const worthReading = (task: Task): boolean =>
  task.dropped === null &&
  task.work.kind === 'make' &&
  task.work.stage === 'built' &&
  livePrs(task).some(pr => pr.state === 'merged') &&
  !livePrs(task).some(prStillOpen);

/** Whether somebody looked, or nobody had to. */
const looked = (standing: ReviewStanding): boolean =>
  standing.kind === 'off' ||
  standing.kind === 'no-loop' ||
  standing.kind === 'passed' ||
  (standing.kind === 'merge-built' && standing.merged);

export interface WorkEndsPorts {
  /** The open tasks as the Board lists them, and one task whole. */
  readonly tasks: () => Promise<readonly Task[]>;
  readonly get: (id: TaskId) => Promise<Task | undefined>;
  readonly standing: (task: Task) => Promise<ReviewStanding>;
  readonly waiting: (task: Task) => Promise<readonly Waiting[]>;
  /** The tasks an open question names, in one read; who cannot say throws, and every one stays. */
  readonly asked: () => Promise<ReadonlySet<TaskId>>;
  /** It has nothing left to prove: a line in its story and one for its lead, once for each `round` at built. */
  readonly over: (task: Task, round: number) => Promise<void>;
  readonly warn: (message: string) => void;
}

export class WorkEnds {
  /** The tasks that stay by what stands on them, or were told of, as they were then: such a one is not read again every minute until it changes. */
  private readonly stays = new Map<TaskId, string>();

  constructor(private readonly ports: WorkEndsPorts) {}

  /** Never rejects: one task that cannot be read stops none of the others. */
  async tick(): Promise<void> {
    try {
      const built = (await this.ports.tasks()).filter(worthReading);
      const open = new Set(built.map(task => task.id));
      for (const id of this.stays.keys()) if (!open.has(id)) this.stays.delete(id);
      // One read holds all that wait, and none is made where nothing gets that far.
      let read: ReturnType<WorkEndsPorts['asked']> | undefined;
      const asked = () => (read ??= this.ports.asked());
      for (const listed of built) {
        const as = `${String(taskRevision(listed))} ${JSON.stringify(prHistory(listed))}`;
        if (this.stays.get(listed.id) === as) continue;
        await this.look(listed.id, as, asked).catch((error: unknown) => this.say(listed.id, error));
      }
    } catch (error) {
      this.say('the built tasks', error);
    }
  }

  private async look(id: TaskId, as: string, asked: WorkEndsPorts['asked']): Promise<void> {
    const task = await this.ports.get(id);
    if (task === undefined) return;
    if (!mayEnd(task)) return void this.stays.set(id, as);
    if (!looked(await this.ports.standing(task)) || (await asked()).has(id)) return;
    if ((await this.ports.waiting(task)).length > 0) return;
    await this.ports.over(task, task.history.findLast(event => event.type === 'staged')?.seq ?? 0);
    this.stays.set(id, as);
  }

  private say(what: string, error: unknown): void {
    this.ports.warn(`whether ${what} is done was not seen: ${error instanceof Error ? error.message : String(error)}`);
  }
}
