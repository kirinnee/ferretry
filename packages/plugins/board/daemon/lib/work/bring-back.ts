/**
 * A DROPPED TASK THAT A PERSON BRINGS BACK (docs/board.md "Bring back"). It stands again where it was: at the stage its story names last before the
 * drop, with its ferret, its plan, its yes and its links, which a drop never took away. The story keeps both moves. Pure: one row in, one row out.
 */
import {
  type CardStage,
  formatTaskRef,
  isTerminalStage,
  type Task,
  type WorkBlock,
  type WorkLaneId,
  workLaneOfTask,
} from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import { BoardIndex } from '../board/graph.ts';
import { cycleCheck } from './blocks-service.ts';
import { effectiveBlocks } from './holds.ts';
import { SLOT_WAIT_PREFIX } from './slot-wait.ts';
import { isPhase, standsAt } from './step-back.ts';

/** The last move before the drop, as the story has it; `undefined` when that part of the story is not kept any more. */
const lastMove = (task: Task): { readonly to: CardStage; readonly reason: string | null } | undefined => {
  const event = task.history.findLast(each => each.type === 'staged' || each.type === 'superseded');
  if (event?.type === 'staged') return { to: event.to, reason: event.reason };
  // A change of mind returned the task to its plan.
  return event === undefined ? undefined : { to: 'spec', reason: null };
};

/**
 * Where it stands again. A task that waited for a slot waits for one again. Any other stop comes back only with the question the owner has about it;
 * without one nobody would ever send it on, so it is parked. A story that names no move leaves what the task holds: a plan, or not even that.
 */
const stageAgain = (task: Task): CardStage => {
  const move = lastMove(task);
  if (move === undefined) return task.work.spec === undefined ? 'triage' : 'spec';
  if (isTerminalStage(move.to)) return 'spec';
  if (move.to !== 'stalled') return move.to;
  return task.work.ownerHold !== undefined || move.reason?.startsWith(SLOT_WAIT_PREFIX) === true ? 'stalled' : 'parked';
};

/** The loop its waits would close now: another task may have been made to wait on it while it was dropped. */
const loopThrough = (task: Task, index: BoardIndex): string | undefined => {
  const after = new BoardIndex([...index.cards.filter(card => card.id !== task.id), task], index.machineId);
  const cycleOf = cycleCheck(after);
  for (const { on } of effectiveBlocks(task, after)) {
    const loop = on === undefined ? null : cycleOf(task.id, { id: on as Task['id'] });
    if (loop !== null) return loop;
  }
  return undefined;
};

/** The task as it stands again, and the move its story gets. */
export interface BroughtBack {
  readonly task: Task;
  readonly move: {
    readonly type: 'staged';
    readonly from: CardStage;
    readonly to: CardStage;
    readonly reason: string;
    readonly lane: WorkLaneId;
  };
}

export const broughtBack = (task: Task, reason: string | undefined, index: BoardIndex): BroughtBack => {
  const ref = formatTaskRef(task);
  if (task.dropped === null) throw new BoardError('invalid', `${ref} is not dropped: there is nothing to bring back`);
  const stage = stageAgain(task);
  const { resumeTo, ...rest } = task.work;
  const waits = stage === 'parked' || stage === 'stalled';
  const work: WorkBlock = { ...rest, stage, ...(waits ? { resumeTo: resumeTo ?? standsAt(task) } : {}) };
  const laneId = workLaneOfTask({ work, assignee: task.assignee });
  const back: Task = { ...task, work, laneId, dropped: null };
  const loop = loopThrough(back, index);
  if (loop !== undefined)
    throw new BoardError(
      'cycle',
      `${ref} does not come back like this, its waits would close a loop: ${loop}. Take one of these waits off first`,
    );
  return {
    task: back,
    move: { type: 'staged', from: 'dropped', to: stage, reason: reason ?? 'brought back', lane: laneId },
  };
};

/** What the ferret that has the task reads when it is back. */
export const backSentence = (task: Task, asked: string | undefined): string => {
  // Who moved it out of the drop is named in the last move; a story that does not end with that move is the owner's word, as it always was.
  const last = task.history.at(-1);
  const by = last?.type === 'staged' && last.from === 'dropped' ? last.actor : undefined;
  return [
    `${by?.kind === 'ferret' ? by.name : 'The owner'} brought ${formatTaskRef(task)} "${task.title}" back. It is at ${task.work.stage} again, where it was before the drop.`,
    asked ??
      (isPhase(task.work.stage)
        ? `Read it (fy task show ${task.id}), then go on with it.`
        : 'Leave it until they say how it goes on.'),
  ].join(' ');
};
