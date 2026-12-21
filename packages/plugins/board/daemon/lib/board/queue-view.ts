/**
 * THE ONE VIEW OF A TASK THE CLASH QUEUE AND THE MERGE GATE JUDGE BY (3487 fix round 7). Round after round the settle trigger
 * missed a write because it compared a hand-picked list of fields while the queue and the gate read others: a refile, a task
 * born with claims. The list is gone. There is ONE function, {@link queueView}, and everything that decides a wait reads a
 * task through it:
 *
 * - the queue (`planClashes`, `settleClashes`, `queueHolds`) and the gate (`mergeGateOf`) each take the board's tasks through
 *   {@link queueBoard} before they look at one, so a field the view does not carry cannot influence a wait;
 * - the settle trigger ({@link queueMoved}) compares the view of the task before a write with the view after it, on EVERY write
 *   path: a write, a create, a spawn, a refile, an archive. A task born (or archived) counts as a change when the queue can see it.
 *
 * The view is the task with only what is KNOWN to be unread taken out: its event window, its prose, its display order, its
 * snooze, who asked, the visibility, and the facts that only say where it landed. Everything else stays, and a field the task
 * gains later is in the view until someone proves the queue never reads it. So a new field over-settles (one idempotent pass)
 * and never under-settles, which is the direction a wait is safe in.
 */
import { NO_FACTS, type Task } from '../../../contract/index.ts';
import { BoardIndex } from './graph.ts';
import { prHistory } from '../../../contract/pr-selection.ts';

/** The task as the queue and the gate read it: the same shape, with the fields they never read taken out. */
export const queueView = (task: Task): Task => {
  const known = views.get(task);
  if (known !== undefined) return known;
  const { facts } = task;
  const view: Task = {
    ...task,
    title: '',
    summary: '',
    premise: '',
    context: '',
    brief: '',
    howToTest: '',
    history: [],
    order: null,
    snoozed: null,
    blocked: null,
    ...(facts === undefined
      ? {}
      : { facts: { ...NO_FACTS, claims: facts.claims, released: facts.released, claimWaits: facts.claimWaits } }),
  };
  delete view.progress;
  delete view.worldBlocks;
  delete view.askedBy;
  delete view.visibility;
  delete view.visibilitySource;
  delete view.approval;
  views.set(task, view);
  views.set(view, view);
  return view;
};

/** A view is made once per task object, and a view is its own view. */
const views = new WeakMap<Task, Task>();

/** The index the queue and the gate read a board through: every task as its {@link queueView}. Idempotent. */
export const queueBoard = (index: BoardIndex): BoardIndex => {
  if (boards.has(index)) return index;
  const board = new BoardIndex(index.cards.map(queueView), index.machineId);
  boards.add(board);
  return board;
};

const boards = new WeakSet<BoardIndex>();

/** A value written the same way whatever order its keys were built in (an absent key and an `undefined` one agree). */
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value).filter(([, each]) => each !== undefined);
    return `{${entries
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, each]) => `${JSON.stringify(key)}:${canonical(each)}`)
      .join(',')}}`;
  }
  return String(JSON.stringify(value));
};

/**
 * Whether anything in the queue's or the gate's reach could see this task at all: it claims, ships, or waits. A task with none of
 * those holds no merge, rides no unit another task rides, and adds no edge to a wait loop, so its birth or removal changes nothing.
 */
const seen = (view: Task): boolean => view.files.length > 0 || prHistory(view).length > 0 || view.dependsOn.length > 0;

/**
 * Whether a write moved anything the clash queue or the merge gate judge: the view of the task before it and after it differ.
 * `undefined` is a task that is not on the board (not born yet, or archived): it differs from a task the queue can see, so a
 * born task with claims and a removed one both count.
 */
export const queueMoved = (before: Task | undefined, after: Task | undefined): boolean => {
  if (before === after) return false;
  if (before === undefined || after === undefined) return seen(queueView((before ?? after) as Task));
  return canonical(queueView(before)) !== canonical(queueView(after));
};
