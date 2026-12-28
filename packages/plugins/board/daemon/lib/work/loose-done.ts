/**
 * A TINY TASK IS NOT DONE WHILE THE OWNER IS STILL ASKED WHAT TO DO WITH ITS CHANGE (docs/board.md "One question, once"). Its ferret was asked whether it is still
 * tiny, and its answer ("done" once more) is only that answer: with the change uncommitted and its item open, "done" would be a wrong word on the board. The task
 * ends by itself after his press, as every tiny one does (`tiny-done.ts`). Pure.
 */
import { askReference } from '@ferretry/core-asks/contract/v2';
import { formatTaskRef, type Task, type TaskId } from '../../../contract/index.ts';
import type { OwnItem } from './job-result.ts';
import { isNotCommitted } from './not-committed.ts';
import type { RealChange } from './real-change.ts';
import { sinceStepBack } from './step-back.ts';
import { workBegan } from './tiny-done.ts';

/** What holds it: his item still `waits`, or he said "Commit it" there and nothing is committed yet. */
export interface LooseDone {
  readonly item: string;
  readonly why: 'waits' | 'commit';
}

/** `alone`: the ferret has no other open task, so an item of this work that names no task is about this one. */
export const looseDone = (
  task: Pick<Task, 'id' | 'history' | 'createdAt'>,
  items: readonly OwnItem[],
  alone: boolean,
  change: RealChange,
): LooseDone | undefined => {
  if (isNotCommitted(change) !== true) return undefined;
  const began = Date.parse(workBegan(task));
  const about = (item: OwnItem): boolean =>
    item.tasks.includes(task.id) || (alone && item.tasks.length === 0 && Date.parse(item.at) >= began);
  const its = items.filter(item => !item.gotIt && sinceStepBack(task, item.at) && about(item));
  const told = its.find(item => item.answered === 'commit');
  if (told !== undefined) return { item: told.id, why: 'commit' };
  const open = its.find(item => item.open && item.answered === undefined);
  return open === undefined ? undefined : { item: open.id, why: 'waits' };
};

/** What the ferret reads when it says done all the same. */
export const looseDoneWords = (task: { readonly id: TaskId }, { item, why }: LooseDone): string =>
  why === 'commit'
    ? `The owner said to commit it (${askReference(item)}), and nothing is committed yet: commit the change, then say done again.`
    : `Heard: ${formatTaskRef(task)} is still the change you triaged. Its change is not committed, and ${askReference(item)} still waits for the owner. ${formatTaskRef(task)} ends by itself after their press: nothing more to do now.`;
