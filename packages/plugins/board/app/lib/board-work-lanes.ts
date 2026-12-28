/**
 * THE NINE WORK LANES AS THE BOARD DRAWS THEM: which tasks stand in which lane, how many each lane holds, and the words
 * a task wears for its kind, stage and badges. Plain values in, plain values out: the daemon decided the lane
 * (`TaskView.lane`, from `workLaneOf`), and this file only groups by it. It never works a lane out of a stage.
 *
 * Every task is a Work task, so a task's stored lane IS the lane it is drawn in: there is no second set of lanes to map from.
 */

import {
  type BoardStateFilter,
  type CardStage,
  type LaneCategory,
  type TaskView,
  type WorkBadge,
  type WorkKind,
  type WorkLaneId,
  WORK_LANES,
  workLaneCategory,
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
  /** The lane has a page that has not been read. */
  readonly more: boolean;
  /** The lane has a page unread and the daemon's count of it is not known (the counts failed or were not kept): `total` is only what was read, never a true number. */
  readonly countUnknown?: boolean;
}

/** What a read of the board knows about the lanes it was paged by: the daemon's counts and which lane has another page. */
export interface WorkSources {
  /** The tasks each lane holds, by that lane's id. */
  readonly counts: ReadonlyMap<string, number> | undefined;
  /** Whether the lane has another page. */
  readonly hasMore: (lane: string) => boolean;
  /**
   * Whether the read asked for that lane at all. A lane it did not ask for (a phone reads the one lane under its strip)
   * holds tasks the page never saw, so its whole count is still to come. A lane the state filter hides counts as read:
   * nothing of it was asked for and none of it is shown. Absent: every lane was read.
   */
  readonly read?: (lane: string) => boolean;
}

/** Whether a state filter shows the lanes of a category: open hides closed lanes, closed shows only them. */
export const showsCategory = (state: BoardStateFilter, category: LaneCategory): boolean =>
  state === 'open' ? category !== 'closed' : state === 'closed' ? category === 'closed' : true;

/**
 * The nine lanes of a Work board with its tasks. A lane's `total` is what was read plus what the daemon says is still
 * unread in its pages. Counts come from the daemon unfiltered, so a lane the page filtered down (`mine`, a date range) is
 * never counted above what it shows once every page was read; an UNREAD lane's count is the daemon's, whatever the board's
 * other filters say. Every lane is returned, empty or not, so the board shows the same nine.
 */
export const workColumns = <T extends { readonly task: Pick<TaskView, 'lane'> }>(
  members: readonly T[],
  sources: WorkSources,
  compare: (left: T, right: T) => number,
): readonly WorkColumn<T>[] => {
  const readIn = new Map<string, number>();
  for (const member of members) readIn.set(member.task.lane, (readIn.get(member.task.lane) ?? 0) + 1);
  const unread = new Map<string, number>();
  const unreadMore = new Set<string>();
  for (const [lane, count] of sources.counts ?? []) {
    if (sources.read !== undefined && !sources.read(lane)) {
      // Never read: what the daemon holds is still to come, less the tasks that arrived live into it (those are among the cards already).
      unread.set(lane, Math.max(0, count - (readIn.get(lane) ?? 0)));
      continue;
    }
    // Read: only a lane with another page has tasks unseen (a lane read in full and then filtered is not counted above what it shows).
    if (!sources.hasMore(lane)) continue;
    unreadMore.add(lane);
    unread.set(lane, Math.max(0, count - (readIn.get(lane) ?? 0)));
  }
  for (const lane of readIn.keys()) if (sources.hasMore(lane)) unreadMore.add(lane);
  return WORK_LANES.map(lane => {
    const cards = members.filter(member => member.task.lane === lane.id).sort(compare);
    return {
      id: lane.id,
      name: lane.name,
      category: lane.category,
      cards,
      total: cards.length + (unread.get(lane.id) ?? 0),
      more: unreadMore.has(lane.id),
      ...(unreadMore.has(lane.id) && sources.counts?.has(lane.id) !== true ? { countUnknown: true } : {}),
    };
  });
};

/** The category the board reads a task's Work lane as: what its counts, closed lane and stale check ask. */
export const categoryOfWorkLane = (lane: WorkLaneId | undefined): LaneCategory | null =>
  lane === undefined ? null : workLaneCategory(lane);

/** The words for a Work kind: what the task IS. The stored word of a Discovery stays `find-out`. */
export const WORK_KIND_LABEL: Readonly<Record<WorkKind, string>> = {
  'find-out': 'discovery',
  make: 'make',
  act: 'act',
  watch: 'watch',
};

/** One plain sentence per kind, for the tooltip. */
export const WORK_KIND_HINT: Readonly<Record<WorkKind, string>> = {
  'find-out': 'Answers a question',
  make: 'Changes something that stays',
  act: 'Does something once',
  watch: 'Looks again and again',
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
  'needs-you': { text: 'needs you', title: 'A question waits for you', tone: 'accent' },
  deadline: { text: 'deadline', title: 'It has a deadline and fails when it passes', tone: 'warn' },
  'not-reviewed': {
    text: 'Built, not reviewed',
    title: 'Nobody else has looked at it: no round passed it, it was merged or moved by hand',
    tone: 'warn',
  },
  failed: { text: 'failed', title: 'It failed, and the history says why', tone: 'err' },
  superseded: { text: 'superseded', title: 'A newer spec replaced it', tone: 'quiet' },
  dropped: { text: 'dropped', title: 'It was dropped', tone: 'quiet' },
};
