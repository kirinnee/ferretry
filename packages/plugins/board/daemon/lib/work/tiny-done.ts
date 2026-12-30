/**
 * A TINY TASK WHOSE RESULT IS TOLD (docs/board.md "Only a lead moves a task"). Its ferret does the work, tells the owner on an item and often says
 * no more: nobody moves the task, and it stays in Doing though he has the result. Once the result is told, the ferret is quiet and nothing on
 * it waits for him, its lead gets one line that says so. In doubt nothing is said. Pure; the service is `tiny-done-service.ts`.
 */
import type { Task, TaskId } from '../../../contract/index.ts';
import { isHisJob, isTiny, type OwnItem } from './job-result.ts';
import { isQuick } from './quick-path.ts';
import { isChanged } from './not-committed.ts';
import type { RealChange } from './real-change.ts';
import { backAtWork } from './slot-wait.ts';

/**
 * His own tiny ask that makes something, at work (or waiting for a slot to go on there) with no plan: the only kind this is said of. Small and larger ones have their plan, their loop or their ferret's word;
 * a watch, a find-out or a thing to do shows nothing in git, so "I look into it" would end it before its answer.
 */
export const isToldOnItsItem = (task: Task): boolean =>
  isHisJob(task) &&
  isTiny(task) &&
  isQuick(task) &&
  task.work.kind === 'make' &&
  backAtWork(task).work.stage === 'work' &&
  task.work.doneSignalledAt === undefined;

/** When its last work began. */
export const workBegan = (task: Pick<Task, 'history' | 'createdAt'>): string =>
  task.history.findLast(event => event.type === 'staged' && event.to === 'work')?.at ?? task.createdAt;

/**
 * The item its ferret told the result in; `waits`: something that is or may be about this task is still open for him; `undefined`: nothing is told. `alone`: the ferret
 * has no other open task, so an item of this work that names no task can only be about this one.
 */
export const toldAtWork = (
  id: TaskId,
  began: string,
  items: readonly OwnItem[],
  alone: boolean,
): OwnItem | 'waits' | undefined => {
  const named = (item: OwnItem): boolean => item.tasks.includes(id);
  const mayBe = items.filter(
    item => named(item) || (item.tasks.length === 0 && Date.parse(item.at) >= Date.parse(began)),
  );
  if (mayBe.some(item => item.open && !item.gotIt)) return 'waits';
  return mayBe.find(item => (alone || named(item)) && (item.gotIt || item.answered !== undefined));
};

/** Whether the work itself is there, by git: an item that only says "I began" says nothing. After "Commit it" it is the commit. Git that cannot tell is no yes. */
export const workIsThere = (item: Pick<OwnItem, 'answered'>, change: RealChange): boolean =>
  item.answered === 'commit' ? change.kind === 'read' && change.commits.length > 0 : isChanged(change);
