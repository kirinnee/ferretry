/**
 * A topic's tree, lanes, counts and LIVE TO-DO LIST, drawn from its tasks on every read (Work wiring E7b). Pure: the caller hands over the
 * tasks and the index they are read against; nothing here is stored, so the list cannot drift from the tasks it is drawn from.
 *
 * The to-do list is the OPEN tasks: title, stage, who holds it and what it still waits on. A task that closes leaves it in the same
 * read, because there is no second copy to keep: the next read draws the list again.
 */
import {
  type Task,
  type TaskId,
  type TodoItem,
  type TopicTask,
  type TopicTreeResponse,
  type WorkLaneId,
  type Wait,
  kindOfUntil,
  openNonCardBlocks,
} from '../../../contract/index.ts';
import { type BoardIndex, type LaneSets, dependencyStatus, taskCategory } from '../board/graph.ts';
import { workViewFacts } from './view-facts.ts';

const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** What a task still waits on: every dependency that is not freed (a dangling one still holds), then every open block on the world. */
export const waitsOf = (task: Task, index: BoardIndex, laneSets: LaneSets): readonly Wait[] => [
  ...task.dependsOn
    .filter(dependency => dependencyStatus(dependency, index, laneSets) !== 'freed')
    .map(
      (dependency): Wait => ({
        kind: kindOfUntil(dependency.until),
        ...(index.isLocal(dependency.task) ? { on: dependency.task.id } : {}),
      }),
    ),
  ...openNonCardBlocks(task).map((block): Wait => ({ kind: block.kind, note: block.note })),
];

export interface TopicDrawing {
  /** Every task of the tree (any depth), whose `parent`s and `children` all lie inside it or are `null`. */
  readonly tasks: readonly Task[];
  /** The tasks the tree is read against: itself and whatever its dependencies name. */
  readonly index: BoardIndex;
  readonly laneSets: LaneSets;
  /** The injected clock's instant (a snooze past it no longer parks a task). */
  readonly now: string;
}

type Drawn = Pick<TopicTreeResponse, 'top' | 'tasks' | 'lanes' | 'counts' | 'todo'>;

/** The tree as the topic page and the agents read it. Same tasks, same instant, same answer. */
export const drawTopic = ({ tasks, index, laneSets, now }: TopicDrawing): Drawn => {
  const inTree = new Set<TaskId>(tasks.map(task => task.id));
  const childrenOf = new Map<TaskId, TaskId[]>();
  for (const task of tasks) {
    const parent = task.parent;
    if (parent === null || !index.isLocal(parent) || !inTree.has(parent.id)) continue;
    childrenOf.set(parent.id, [...(childrenOf.get(parent.id) ?? []), task.id]);
  }
  const drawn = [...tasks]
    .sort((a, b) => byId(a.id, b.id))
    .map(task => {
      const facts = workViewFacts(task, {
        category: taskCategory(task, laneSets),
        index,
        blockedBy: [],
        dangling: false,
        openAsks: [],
        now,
      });
      // `workViewFacts` always names a lane; the view type only leaves it optional for old daemons.
      const lane = facts.lane as WorkLaneId;
      const entry: TopicTask = {
        id: task.id,
        title: task.title,
        parent: task.parent !== null && index.isLocal(task.parent) ? task.parent.id : null,
        lane,
        stage: task.work?.stage ?? null,
        kind: task.work?.kind ?? null,
        owner: task.owner,
        assignee: task.assignee,
        open: lane !== 'done' && task.dropped === null,
        waits: [...waitsOf(task, index, laneSets)],
        children: [...(childrenOf.get(task.id) ?? [])].sort(byId),
      };
      return entry;
    });
  const top = drawn.filter(entry => entry.parent === null || !inTree.has(entry.parent)).map(entry => entry.id);
  const lanes: Record<string, number> = {};
  for (const entry of drawn) lanes[entry.lane] = (lanes[entry.lane] ?? 0) + 1;
  const open = drawn.filter(entry => entry.open);
  const todo: TodoItem[] = open.map(entry => ({
    id: entry.id,
    title: entry.title,
    stage: entry.stage,
    lane: entry.lane,
    who: entry.assignee ?? entry.owner,
    waits: entry.waits,
  }));
  return {
    top,
    tasks: drawn,
    lanes,
    counts: { total: drawn.length, open: open.length, closed: drawn.length - open.length },
    todo,
  };
};
