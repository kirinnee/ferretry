/**
 * THE TOPIC PAGE'S TASKS, AS PLAIN VALUES (Work E16): the tasks of one topic grouped into the nine Work lanes, and the one-line health
 * the page's header shows. The daemon decided each task's lane and badges; this file only groups and counts. It reads no clock (the
 * caller passes `now`) and no network.
 *
 * HEALTH is a plain reading of the badges, never a score:
 *   Off track   a task failed (its deadline passed while it waited or ran)
 *   At risk     a task is blocked, waits on something that can no longer free it, is stalled, or waits on the owner
 *   On track    none of those
 * A topic with no task has no health: there is nothing to read.
 */

import { type TaskView, WORK_LANES, type WorkBadge, type WorkLane, type WorkLaneId } from '../../contract/index.ts';

export interface LaneGroup {
  readonly lane: WorkLane;
  readonly tasks: readonly TaskView[];
}

const HOLDING_BACK: readonly WorkBadge[] = ['blocked', 'dangling', 'stalled', 'needs-you'];

/** The lane a task stands in: the daemon's, or New for a task from a daemon that sends none. */
const laneOf = (task: Pick<TaskView, 'lane'>): WorkLaneId => task.lane ?? 'new';

/** The nine lanes in board order, each with the tasks standing in it (oldest id first); a lane with no task is left out. */
export const laneGroups = (tasks: readonly TaskView[]): readonly LaneGroup[] =>
  WORK_LANES.map(lane => ({
    lane,
    tasks: tasks.filter(task => laneOf(task) === lane.id).sort((left, right) => left.id.localeCompare(right.id)),
  })).filter(group => group.tasks.length > 0);

type TopicHealthId = 'on-track' | 'at-risk' | 'off-track';

export interface TopicHealth {
  readonly id: TopicHealthId;
  readonly label: string;
  /** Why, in short counts ("2 blocked, 1 needs you"); empty for On track. */
  readonly why: string;
  /** When a task of the topic last moved (epoch ms), or `null` when none says. */
  readonly touchedAt: number | null;
}

const LABEL: Readonly<Record<TopicHealthId, string>> = {
  'on-track': 'On track',
  'at-risk': 'At risk',
  'off-track': 'Off track',
};

const PHRASE: Readonly<Record<WorkBadge, string>> = {
  blocked: 'blocked',
  dangling: 'waiting on a gone task',
  stalled: 'stalled',
  'needs-you': 'need you',
  deadline: 'with a deadline',
  failed: 'failed',
  superseded: 'superseded',
  dropped: 'dropped',
};

const countOf = (tasks: readonly TaskView[], badge: WorkBadge): number =>
  tasks.filter(task => task.badges?.includes(badge) === true).length;

/** The health of a topic's tasks, or `null` for a topic that holds none. A finished task wears no holding-back badge, so it never counts. */
export const topicHealth = (tasks: readonly TaskView[]): TopicHealth | null => {
  if (tasks.length === 0) return null;
  const failed = countOf(tasks, 'failed');
  const held = HOLDING_BACK.map(badge => ({ badge, n: countOf(tasks, badge) })).filter(each => each.n > 0);
  const id: TopicHealthId = failed > 0 ? 'off-track' : held.length > 0 ? 'at-risk' : 'on-track';
  const parts = [...(failed > 0 ? [{ badge: 'failed' as const, n: failed }] : []), ...held];
  const touched = tasks
    .map(task => (task.lastTouchedAt === null ? Number.NaN : Date.parse(task.lastTouchedAt)))
    .filter(time => !Number.isNaN(time));
  return {
    id,
    label: LABEL[id],
    why: parts.map(part => `${part.n} ${PHRASE[part.badge]}`).join(', '),
    touchedAt: touched.length === 0 ? null : Math.max(...touched),
  };
};
