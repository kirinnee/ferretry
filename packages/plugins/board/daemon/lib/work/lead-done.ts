/**
 * A LEAD SAYS DONE (docs/board.md "Only a lead moves a task"): `fy signal done` of the ferret that leads a task is its own word, so the task goes to done with it,
 * a planned one too, and what it lacked on the way stands in its story. A done kept while something was open ends the task the same way, once that is over.
 *
 * WHAT KEEPS IT OPEN: an open pull request, an open wait (the done is kept, `work.doneSignalledAt`), and a question about it that waits for the owner: a done
 * answers nothing for them. A task that was parked, or that a loop stopped for the owner, stays where it was put, and a Watch goes on until its window ends.
 */
import { livePrs, type Task, workLaneOfTask } from '../../../contract/index.ts';
import { type TaskContext, withEvent } from '../board/task-actions.ts';
import { withAnswer } from './answer-rules.ts';
import type { Waiting } from './dependencies.ts';
import { changedUnasked, prStillOpen } from './quick-path.ts';
import { type ReviewMarks, reviewStandingOf } from './review-marks.ts';
import type { ReviewStanding } from './review-gate.ts';
import { backAtWork } from './slot-wait.ts';
import { correctedWork, openNote, roadTo } from './stage-correction.ts';
import { isPhase } from './step-back.ts';

const REASON = 'its lead said done';

type DoneContext = Pick<TaskContext, 'now' | 'actor'>;

/** What the rule reads of the task beyond its own row. */
export interface LeadDonePorts {
  readonly reviews?: Pick<ReviewMarks, 'standing' | 'unseen'>;
  /** Whether the GitHub watch is on: with it off a just-linked pull request (`unknown`) never resolves, so it holds no done. Absent: on. */
  readonly githubWatching?: () => boolean;
  /** Whether a question about its plan or its design waits for the owner. Throws when nobody can say: the done is tried again then. */
  readonly asksOwner?: (task: Task) => Promise<boolean>;
  /** What else it goes to done without, as nouns. */
  readonly lacking?: (task: Task) => Promise<readonly string[]>;
}

/** Whether a done may end the task from where it stands. */
const mayEnd = (task: Task): boolean =>
  task.dropped === null &&
  isPhase(task.work.stage) &&
  task.work.stage !== 'done' &&
  task.work.ownerHold === undefined &&
  task.work.kind !== 'watch';

const holdsDone = (task: Task, watching: boolean): boolean =>
  livePrs(task).some(pr => prStillOpen(pr) && (watching || pr.state !== 'unknown'));

/** A task whose done is kept and still to come, also while it waits for a slot: the watcher and a settling dependency both ask it. */
export const isDoneKept = (task: Task): boolean => task.work.doneSignalledAt !== undefined && mayEnd(backAtWork(task));

/** The same with no open pull request left: the event that left none ends it. */
export const isDoneDue = (task: Task): boolean => isDoneKept(task) && !livePrs(task).some(prStillOpen);

/** `task` at done, every stage on the way with it; as it was where the rules of the stages have a no even for a lead. */
export const endedByLead = (
  task: Task,
  context: DoneContext,
  review?: ReviewStanding,
  lacking: readonly string[] = [],
): Task => {
  const notes = new Set<string>();
  const without = new Set<string>([
    ...lacking,
    ...(changedUnasked(task) ? ['a yes to the change its pull request makes'] : []),
    ...(task.work.kind === 'find-out' && task.work.answer === undefined ? ['a word on what it found'] : []),
  ]);
  let ended = task;
  for (const stage of roadTo(task, 'done', true)) {
    const decided = correctedWork(ended, { stage, reason: REASON }, context.now, { review, leads: true });
    if (!decided.ok) return task;
    const { work, from, to, reason } = decided.value;
    for (const each of decided.value.notes) notes.add(each);
    for (const each of decided.value.without) without.add(each);
    const lane = workLaneOfTask({ work, assignee: ended.assignee });
    ended = withEvent({ ...ended, work, laneId: lane }, { type: 'staged', from, to, reason, lane }, context);
  }
  return notes.size + without.size === 0
    ? ended
    : withEvent(ended, { type: 'note', text: openNote([...notes], [...without]) }, context);
};

/** The task after its lead said done, or after what held a kept done is over: at done, or open with the done kept. `words`: what the lead said, the answer of a Discovery. */
export const leadDone = async (
  task: Task,
  context: DoneContext,
  waiting: readonly Waiting[],
  ports: LeadDonePorts,
  words?: string,
): Promise<Task> => {
  if (!mayEnd(task) || (await ports.asksOwner?.(task)) === true) return task;
  const by = context.actor.kind === 'ferret' ? context.actor.ferret : undefined;
  const said = { ...task, work: withAnswer(task.work, words, context.now, by) };
  if (waiting.length > 0 || holdsDone(task, ports.githubWatching?.() ?? true))
    return said.work.doneSignalledAt === undefined
      ? { ...said, work: { ...said.work, doneSignalledAt: context.now } }
      : said;
  const review = ports.reviews === undefined ? undefined : await reviewStandingOf(task, ports.reviews);
  return endedByLead(said, context, review, await ports.lacking?.(task));
};
