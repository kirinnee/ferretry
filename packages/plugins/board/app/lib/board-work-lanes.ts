/**
 * THE NINE WORK LANES AS THE BOARD DRAWS THEM: which tasks stand in which lane, how many each lane holds, and the words
 * a task wears for its kind, stage and badges. Plain values in, plain values out: the daemon decided the lane
 * (`TaskView.lane`, from `workLaneOf`), and this file only groups by it. It never works a lane out of a stage.
 *
 * A board is a WORK board when every task on it carries `lane`. An older daemon sends none, and its board is drawn from
 * its own lane set exactly as before: one decision, taken per project, never per task, so a board is never half one
 * and half the other.
 */

import {
  type BoardStateFilter,
  type CardStage,
  type LaneCategory,
  type LaneSet,
  type TaskView,
  type WorkBadge,
  type WorkKind,
  type WorkLaneId,
  WORK_LANES,
  WORK_LANE_IDS,
  workLaneCategory,
  workLaneOfOldLane,
} from '../../contract/index.ts';

/** A lane of a Work board: the fixed nine, in board order. */
export interface WorkColumn<T> {
  readonly id: WorkLaneId;
  readonly name: string;
  readonly category: LaneCategory;
  /** The tasks read so far, in the caller's order. */
  readonly cards: readonly T[];
  /** How many tasks the lane holds, whatever pages were read. */
  readonly total: number;
  /** Some page that feeds this lane has not been read. */
  readonly more: boolean;
}

/** Whether a project's board is drawn as the nine Work lanes: it holds a task and every task says its lane. */
export const isWorkBoard = (tasks: readonly Pick<TaskView, 'lane'>[]): boolean =>
  tasks.length > 0 && tasks.every(task => task.lane !== undefined);

/** What a read of the board knows about the lanes it was paged by: the daemon's counts and which lane has another page. */
export interface WorkSources {
  readonly laneSet: Pick<LaneSet, 'lanes'> | null;
  /** The tasks each lane the daemon pages holds, by that lane's own id. */
  readonly counts: ReadonlyMap<string, number> | undefined;
  /** Of those counts, how many are snoozed old tasks: stored in that lane, read as Parked. Absent: none. */
  readonly snoozed?: ReadonlyMap<string, number> | undefined;
  /**
   * Of each stored lane, how many DROPPED tasks it holds (`counts` leaves them out). A dropped task reads as Done wherever it
   * is stored, so while the state shows dropped tasks this share of every lane belongs to Done. Absent: none.
   */
  readonly dropped?: ReadonlyMap<string, number> | undefined;
  /** Whether the lane the daemon pages by that id has another page. */
  readonly hasMore: (sourceLane: string) => boolean;
  /**
   * Whether the read asked for that lane at all. A lane it did not ask for (a phone reads the one lane under its strip)
   * holds tasks the page never saw, so its whole count belongs to the lane it feeds. A lane the state filter hides counts
   * as read: nothing of it was asked for and none of it is shown. Absent: every lane was read.
   */
  readonly read?: (sourceLane: string) => boolean;
  /** The state filter. While it shows dropped tasks, another page of ANY lane may bring some, and they read as Done. */
  readonly state?: BoardStateFilter;
}

const isWorkLaneId = (id: string): id is WorkLaneId => (WORK_LANE_IDS as readonly string[]).includes(id);

/**
 * The Work lane a page the daemon reads by `sourceLane` feeds: an old lane feeds the lane its category reads as (the
 * same map the daemon uses for a task that was never marked), and a Work lane id feeds itself. `null` for a lane this
 * build does not know.
 */
export const workLaneFed = (sourceLane: string, laneSet: Pick<LaneSet, 'lanes'> | null): WorkLaneId | null => {
  const old = laneSet?.lanes.find(lane => lane.id === sourceLane);
  if (old !== undefined) return workLaneOfOldLane(old.category, { parked: false, dropped: false });
  return isWorkLaneId(sourceLane) ? sourceLane : null;
};

/** Whether a state filter shows the lanes of a category: open hides closed lanes, closed shows only them. */
export const showsCategory = (state: BoardStateFilter, category: LaneCategory): boolean =>
  state === 'open' ? category !== 'closed' : state === 'closed' ? category === 'closed' : true;

/** Whether a state filter shows dropped tasks: they read as Done wherever they are stored (see `laneNamed`). */
export const showsDropped = (state: BoardStateFilter): boolean => state === 'dropped' || state === 'all';

/** The category of the lane the daemon pages by `sourceLane` (an old lane's own, or a Work lane's); `null` when unknown. */
export const sourceCategory = (sourceLane: string, laneSet: Pick<LaneSet, 'lanes'> | null): LaneCategory | null =>
  laneSet?.lanes.find(lane => lane.id === sourceLane)?.category ??
  (isWorkLaneId(sourceLane) ? workLaneCategory(sourceLane) : null);

/** Whether `sourceLane` is one of the board's own lanes and not a closed one: a snooze can park what it holds. */
const isOpenOldLane = (sourceLane: string, laneSet: Pick<LaneSet, 'lanes'> | null): boolean => {
  const old = laneSet?.lanes.find(lane => lane.id === sourceLane);
  return old !== undefined && old.category !== 'closed';
};

/**
 * Whether a page the daemon reads by `sourceLane` is what a reader means by `named`: that very lane, or, when `named` is a
 * Work lane, any lane that feeds it. A Work lane is a column of several stored lanes (its own id and every old lane of
 * its category), so a phone's chip and a column's "Show more" must reach all of them. Parked is fed by EVERY open old
 * lane: a snoozed task stays stored under its old lane and only the view reads it as parked. So is Done, while the state
 * shows dropped tasks: the daemon reads a dropped task as `done` whatever lane it was dropped from.
 */
export const laneNamed = (
  named: string,
  sourceLane: string,
  laneSet: Pick<LaneSet, 'lanes'> | null,
  state: BoardStateFilter,
): boolean =>
  sourceLane === named ||
  workLaneFed(sourceLane, laneSet) === named ||
  (named === 'parked' && isOpenOldLane(sourceLane, laneSet)) ||
  (named === 'done' && showsDropped(state));

/**
 * The nine lanes of a Work board with its tasks. A lane's `total` is what was read plus what the daemon says is still
 * unread in the pages that feed it. Each stored lane's count is split into its open tasks (they feed the lane its category
 * reads as) and its snoozed ones (they feed Parked); for a lane that was read, the unread share of each is what the
 * daemon counts minus what the page showed. Counts come from the daemon unfiltered, so a lane the page filtered down
 * (`mine`, a date range) is never counted above what it shows once every page was read; an UNREAD lane's count is the
 * daemon's, whatever the board's other filters say. While the state shows dropped tasks, each stored lane's dropped share
 * (its own count, apart from the open one) feeds Done the same way: an unread lane's whole share, a read lane's unseen
 * rest. Every lane is returned, empty or not, so the board shows the same nine.
 */
export const workColumns = <
  T extends { readonly task: Pick<TaskView, 'lane' | 'laneId'> & Partial<Pick<TaskView, 'dropped'>> },
>(
  members: readonly T[],
  sources: WorkSources,
  compare: (left: T, right: T) => number,
): readonly WorkColumn<T>[] => {
  const readOpen = new Map<string, number>();
  const readSnoozed = new Map<string, number>();
  const readDropped = new Map<string, number>();
  for (const member of members) {
    // A dropped task is counted apart (the daemon's counts leave it out and its own share feeds Done); so is a snoozed one:
    // a task of an old lane that reads as parked.
    const into = Boolean(member.task.dropped)
      ? readDropped
      : member.task.lane === 'parked' && isOpenOldLane(member.task.laneId, sources.laneSet)
        ? readSnoozed
        : readOpen;
    into.set(member.task.laneId, (into.get(member.task.laneId) ?? 0) + 1);
  }
  const unread = new Map<WorkLaneId, number>();
  const unreadMore = new Set<WorkLaneId>();
  // Another page of a stored lane has tasks of the lane it feeds; while dropped tasks are shown it may also hold dropped ones (Done).
  const markMore = (fed: WorkLaneId | null): void => {
    if (fed !== null && sources.state !== 'dropped') unreadMore.add(fed);
    if (sources.state !== undefined && showsDropped(sources.state)) unreadMore.add('done');
  };
  const add = (lane: WorkLaneId, count: number): void => {
    unread.set(lane, (unread.get(lane) ?? 0) + count);
  };
  // The dropped share counts only while dropped tasks are shown: otherwise Done holds none of them.
  const dropsShown = sources.state !== undefined && showsDropped(sources.state);
  const droppedIn = (sourceLane: string): number => (dropsShown ? (sources.dropped?.get(sourceLane) ?? 0) : 0);
  const stored = new Set([...(sources.counts?.keys() ?? []), ...(dropsShown ? (sources.dropped?.keys() ?? []) : [])]);
  for (const sourceLane of stored) {
    const count = sources.counts?.get(sourceLane) ?? 0;
    const drops = droppedIn(sourceLane);
    const fed = workLaneFed(sourceLane, sources.laneSet);
    if (fed === null) continue;
    // A snooze reads as Parked only for an old lane (a Work lane's tasks are never parked by a snooze).
    const snoozed = isOpenOldLane(sourceLane, sources.laneSet)
      ? Math.min(count, sources.snoozed?.get(sourceLane) ?? 0)
      : 0;
    const open = count - snoozed;
    if (sources.read !== undefined && !sources.read(sourceLane)) {
      // Never read: nothing of it is among the cards, so all of it is still to come.
      add(fed, open);
      add('parked', snoozed);
      add('done', drops);
      continue;
    }
    // Read: only a lane with another page has tasks unseen (a lane read in full and then filtered is not counted above what it shows).
    if (!sources.hasMore(sourceLane)) continue;
    markMore(fed);
    add(fed, Math.max(0, open - (readOpen.get(sourceLane) ?? 0)));
    add('done', Math.max(0, drops - (readDropped.get(sourceLane) ?? 0)));
    const unseenSnoozed = Math.max(0, snoozed - (readSnoozed.get(sourceLane) ?? 0));
    add('parked', unseenSnoozed);
    if (unseenSnoozed > 0) unreadMore.add('parked');
  }
  for (const sourceLane of new Set(members.map(member => member.task.laneId))) {
    if (sources.hasMore(sourceLane)) markMore(workLaneFed(sourceLane, sources.laneSet));
  }
  return WORK_LANES.map(lane => {
    const cards = members.filter(member => member.task.lane === lane.id).sort(compare);
    return {
      id: lane.id,
      name: lane.name,
      category: lane.category,
      cards,
      total: cards.length + (unread.get(lane.id) ?? 0),
      more: unreadMore.has(lane.id),
    };
  });
};

/** The category the board reads a task's Work lane as: what its counts, closed lane and stale check ask. */
export const categoryOfWorkLane = (lane: WorkLaneId | undefined): LaneCategory | null =>
  lane === undefined ? null : workLaneCategory(lane);

/** The words for a Work kind: what the task IS. */
export const WORK_KIND_LABEL: Readonly<Record<WorkKind, string>> = {
  'find-out': 'find out',
  make: 'make',
  act: 'act',
  watch: 'watch',
};

/** One plain sentence per kind, for the tooltip. */
export const WORK_KIND_HINT: Readonly<Record<WorkKind, string>> = {
  'find-out': 'Find out an answer',
  make: 'Make something that is kept',
  act: 'Do something in the world',
  watch: 'Watch a probe over a window',
};

/** The words for a stage, as the task face shows them next to its lane. */
export const STAGE_LABEL: Readonly<Record<CardStage, string>> = {
  triage: 'triage',
  discovery: 'discovery',
  spec: 'spec',
  plans: 'plans',
  work: 'work',
  built: 'built',
  proven: 'proven',
  done: 'done',
  parked: 'parked',
  superseded: 'superseded',
  dropped: 'dropped',
  stalled: 'stalled',
  failed: 'failed',
};

/**
 * What a badge says. `stalled` says what the board says about it ("waiting for a slot"); `tone` is how the segment is
 * coloured (the same words the rest of the face uses).
 */
export const BADGE_TEXT: Readonly<
  Record<
    WorkBadge,
    { readonly text: string; readonly title: string; readonly tone: 'warn' | 'err' | 'accent' | 'quiet' | 'pend' }
  >
> = {
  blocked: { text: 'blocked', title: 'Something holds it back; it keeps its place', tone: 'warn' },
  dangling: {
    text: 'wait can never end',
    title: 'A block waits on a task that is gone or ended without finishing: remove or replace the wait',
    tone: 'err',
  },
  stalled: { text: 'waiting for a slot', title: 'Over capacity: it keeps its place in the queue', tone: 'pend' },
  'needs-you': { text: 'needs you', title: 'An open ask waits for you', tone: 'accent' },
  deadline: { text: 'deadline', title: 'It has a deadline and fails when it passes', tone: 'warn' },
  failed: { text: 'failed', title: 'It failed, and the history says why', tone: 'err' },
  superseded: { text: 'superseded', title: 'A newer spec replaced it', tone: 'quiet' },
  dropped: { text: 'dropped', title: 'It was dropped', tone: 'quiet' },
};
