/**
 * THE TOPIC PAGE'S TASKS, AS PLAIN VALUES (Work E16): the topic's tree grouped into the nine Work lanes, a child shown under its parent,
 * and the one-line health the page's header shows. The daemon decided each task's lane and what it waits on (`GET /v1/board/topics/:ask`);
 * this file only groups and counts. It reads no clock and no network.
 *
 * HEALTH is a plain reading of the tree, never a score:
 *   Off track   a task failed (its deadline passed while it waited or ran)
 *   At risk     an open task is stalled or waits on something other than an ordinary approval
 *   On track    none of those
 * A topic with no task has no health: there is nothing to read.
 */

import { WORK_LANES, type TopicTask, type WorkLane } from '../../contract/index.ts';

/** One task in its lane: how deep it sits under another task of the topic, and that parent's title. */
export interface TopicRow {
  readonly task: TopicTask;
  /** 0 for a top task; 1 for its child, and so on (capped, so a deep tree still fits a phone). */
  readonly depth: number;
  /** The title of the task it hangs under, when that task is in the tree. */
  readonly under: string | null;
}

export interface LaneGroup {
  readonly lane: WorkLane;
  readonly rows: readonly TopicRow[];
}

/** The deepest indent drawn: past this a child sits at the same step, and still names its parent. */
const MAX_DEPTH = 3;

const byId = (left: { readonly id: string }, right: { readonly id: string }): number =>
  left.id.localeCompare(right.id, 'en', { numeric: true });

/** How many tasks of the tree sit above this one; a cycle (which the board refuses) stops at the first repeat. */
const depthOf = (task: TopicTask, byTask: ReadonlyMap<string, TopicTask>): number => {
  const seen = new Set<string>([task.id]);
  let depth = 0;
  for (let up = task.parent; up !== null && !seen.has(up); up = byTask.get(up)?.parent ?? null) {
    if (!byTask.has(up)) break;
    seen.add(up);
    depth += 1;
  }
  return Math.min(depth, MAX_DEPTH);
};

/**
 * The tasks in tree order: each top task (one with no parent in the topic) followed by its children, and theirs, every sibling in id
 * order. A task whose parent is not in the topic counts as a top task; a cycle (which the board refuses) is cut at its first repeat
 * and the tasks left over follow in id order, so every task appears exactly once.
 */
const inTreeOrder = (tasks: readonly TopicTask[], byTask: ReadonlyMap<string, TopicTask>): readonly TopicTask[] => {
  const children = new Map<string, TopicTask[]>();
  const tops: TopicTask[] = [];
  for (const task of [...tasks].sort(byId)) {
    const parent = task.parent !== null && task.parent !== task.id && byTask.has(task.parent) ? task.parent : null;
    if (parent === null) tops.push(task);
    else children.set(parent, [...(children.get(parent) ?? []), task]);
  }
  const placed = new Set<string>();
  const ordered: TopicTask[] = [];
  const walk = (task: TopicTask): void => {
    if (placed.has(task.id)) return;
    placed.add(task.id);
    ordered.push(task);
    for (const child of children.get(task.id) ?? []) walk(child);
  };
  for (const task of tops) walk(task);
  for (const task of [...tasks].sort(byId)) walk(task);
  return ordered;
};

/** The nine lanes in board order, each with the tasks standing in it (a child right after its parent, else oldest id first); a lane with no task is left out. */
export const laneGroups = (tasks: readonly TopicTask[]): readonly LaneGroup[] => {
  const byTask = new Map(tasks.map(task => [task.id, task] as const));
  const ordered = inTreeOrder(tasks, byTask);
  return WORK_LANES.map(lane => ({
    lane,
    rows: ordered
      .filter(task => task.lane === lane.id)
      .map(
        (task): TopicRow => ({
          task,
          depth: depthOf(task, byTask),
          under: task.parent === null ? null : (byTask.get(task.parent)?.title ?? null),
        }),
      ),
  })).filter(group => group.rows.length > 0);
};

type TopicHealthId = 'on-track' | 'at-risk' | 'off-track';

export interface TopicHealth {
  readonly id: TopicHealthId;
  readonly label: string;
  /** Why, in short counts ("2 blocked, 1 needs you"); empty for On track. */
  readonly why: string;
}

const LABEL: Readonly<Record<TopicHealthId, string>> = {
  'on-track': 'On track',
  'at-risk': 'At risk',
  'off-track': 'Off track',
};

/** Owner waits that signal risk. An ordinary approval is expected progress. */
const OWNER_WAITS: ReadonlySet<string> = new Set(['decision', 'owner-action']);

const needsOwner = (task: TopicTask): boolean => task.waits.some(wait => OWNER_WAITS.has(wait.kind));

/** The health of a topic's tasks, or `null` for a topic that holds none. A finished task waits on nothing, so it never counts. */
export const topicHealth = (tasks: readonly TopicTask[]): TopicHealth | null => {
  if (tasks.length === 0) return null;
  const open = tasks.filter(task => task.open);
  const failed = tasks.filter(task => task.stage === 'failed').length;
  const stalled = open.filter(task => task.stage === 'stalled').length;
  const owner = open.filter(needsOwner).length;
  const blocked = open.filter(task => task.waits.some(wait => wait.kind !== 'approval') && !needsOwner(task)).length;
  const parts = [
    { n: failed, words: 'failed' },
    { n: blocked, words: 'blocked' },
    { n: stalled, words: 'stalled' },
    { n: owner, words: 'need you' },
  ].filter(part => part.n > 0);
  const id: TopicHealthId = failed > 0 ? 'off-track' : parts.length > 0 ? 'at-risk' : 'on-track';
  return { id, label: LABEL[id], why: parts.map(part => `${part.n} ${part.words}`).join(', ') };
};
