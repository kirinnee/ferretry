/**
 * WHERE A TASK WAS, MOMENT BY MOMENT. The board records no "lane moved" event, so the lane is replayed from the events that
 * carry one and from `assigned`, which carries none. The one rule that names a lane from a stage is Board's `workLaneOf`; the
 * lane an event RECORDED is used as recorded and never worked out again.
 *
 * WHICH EVENTS MOVE THE LANE (every kind of `TaskEvent`, in `board/contract/wire.ts`):
 *   created (laneId) · triaged (lane) · staged (lane) · superseded (lane)  → the lane the event recorded
 *   dropped                                                                                   → Done (a drop writes no `staged`)
 *   assigned                                                                                  → splits Ready from Doing, only while the stage is `work`
 *   note, clarified, linked, depended, undepended, blocked, unblocked, field-edited, file-claimed, file-released, ordered,
 *   reparented, spec-written, spec-approved, refiled (a refile leaves stage and lane alone)    → none
 *
 * Pure and total. Segments never overlap and add up to the whole age of the task (`start` to `end`): a stretch before the oldest
 * event that was read, and a last stretch the events cannot explain (the scheduler parks or lifts a task with only a note), is
 * a segment of lane `null`, which a reader says as "not known".
 */
import type { TaskEvent } from './wire.ts';
import { type WorkLaneId, workLaneOf } from './work-lanes.ts';
import type { CardStage } from './work/phases.ts';

export interface LaneSegment {
  /** `null`: nobody recorded where the task was. */
  readonly lane: WorkLaneId | null;
  readonly from: number;
  readonly to: number;
  /** Who ended the stretch: the daemon (the watcher, the scheduler), someone else, or nobody (it runs to the end). */
  readonly by: 'daemon' | 'other' | null;
}

/** A ferret on the task: from when (`null`: from its birth, which only the ferret's own record says) to when (`null`: still on it). */
export interface AssignedSpan {
  readonly ferret: string;
  readonly from: number | null;
  readonly to: number | null;
  /** The Board moved the holder with only a note (the scheduler hands a task back): when it let go is not recorded. */
  readonly endUnknown?: true;
}

const at = (event: TaskEvent): number => Date.parse(event.at);

/** Oldest first, by the sequence number (the order the board wrote them in), never by the clock. */
const inOrder = (events: readonly TaskEvent[]): readonly TaskEvent[] => [...events].sort((a, b) => a.seq - b.seq);

/** The events that RECORD a lane: after the last one, a move the events do not name can have happened. */
const LANE_EVENTS: ReadonlySet<string> = new Set(['created', 'triaged', 'superseded', 'staged', 'dropped']);

/**
 * The lane stretches of a task between `start` and `end`. `current` is the lane the Board stores for the task now: when the
 * events end in another one, the last stretch is not known.
 */
export function replayLanes(
  events: readonly TaskEvent[],
  range: { readonly start: number; readonly end: number; readonly current?: WorkLaneId },
): readonly LaneSegment[] {
  const { start, end } = range;
  const out: LaneSegment[] = [];
  let cursor = start;
  let lane: WorkLaneId | null = null;
  let stage: CardStage | null = null;
  let working = false;
  // Where the last event that RECORDED a lane was: a move the events do not name happened somewhere after it, so what the replay
  // drew since then is not known.
  let anchor = start;
  const forgetSince = (from: number): void => {
    const kept = out.flatMap(seg => (seg.from >= from ? [] : [seg.to > from ? { ...seg, to: from } : seg]));
    out.length = 0;
    out.push(...kept);
    cursor = Math.min(cursor, from);
    lane = null;
  };
  const close = (until: number, by: LaneSegment['by']): void => {
    const to = Math.min(Math.max(until, cursor), end);
    if (to > cursor) {
      const last = out.at(-1);
      if (last !== undefined && last.lane === lane && last.to === cursor) out[out.length - 1] = { ...last, to, by };
      else out.push({ lane, from: cursor, to, by });
    }
    cursor = Math.max(cursor, to);
  };
  for (const event of inOrder(events)) {
    // The Board moved the stage somewhere the events do not say (the scheduler parks or lifts with only a note): the stretch before this move is not known.
    if (event.type === 'staged' && stage !== null && event.from !== null && event.from !== stage) forgetSince(anchor);
    close(at(event), event.actor.kind === 'daemon' ? 'daemon' : 'other');
    switch (event.type) {
      case 'created':
        lane = event.laneId;
        stage = lane === 'new' ? 'triage' : null;
        break;
      case 'triaged':
        lane = event.lane;
        break;
      case 'superseded':
        lane = event.lane;
        stage = 'spec';
        break;
      case 'staged':
        lane = event.lane;
        stage = event.to;
        break;
      case 'dropped':
        lane = workLaneOf('dropped', { working: false, proving: false });
        stage = 'dropped';
        break;
      case 'assigned':
        working = event.to !== null;
        if (stage === 'work') lane = workLaneOf('work', { working, proving: false });
        break;
      default:
        break;
    }
    if (LANE_EVENTS.has(event.type)) anchor = cursor;
  }
  close(end, null);
  // A stored lane the events do not reach (a note-only move): the stretch they cannot explain is not known. Proving is not recorded.
  const stored = range.current === 'proving' ? 'built' : range.current;
  if (stored !== undefined && lane !== null && lane !== stored) {
    forgetSince(anchor);
    close(end, null);
  }
  return out;
}

/**
 * Who held the task and when. The holder before the first `assigned` event is that event's `from`. A ferret that starts on a task
 * nobody holds holds it from then on and the Board writes NO `assigned` event for it (it writes the `staged` to work), so a holder
 * the events do not name is whoever holds it now (`assignee`), from that move.
 */
export function assignedSpans(events: readonly TaskEvent[], assignee: string | null): readonly AssignedSpan[] {
  const spans: AssignedSpan[] = [];
  const ordered = inOrder(events);
  const moves = ordered.flatMap(event => (event.type === 'assigned' ? [event] : []));
  const first = moves[0];
  // The holder the events do not name held the task from the first move into work, however long before that it lived.
  const worked = ordered.filter(event => event.type === 'staged' && event.to === 'work');
  const began = worked[0] === undefined ? null : at(worked[0]);
  let open: { ferret: string; from: number | null } | null =
    first === undefined || first.from === null ? null : { ferret: first.from, from: began };
  for (const event of moves) {
    const when = at(event);
    if (open !== null) spans.push({ ferret: open.ferret, from: open.from, to: Math.max(when, open.from ?? when) });
    open = event.to === null ? null : { ferret: event.to, from: when };
  }
  if (open === null && assignee !== null) {
    const started = first === undefined ? worked[0] : worked.at(-1);
    open = { ferret: assignee, from: started === undefined ? null : at(started) };
  }
  if (open !== null)
    spans.push({
      ferret: open.ferret,
      from: open.from,
      to: null,
      ...(open.ferret === assignee ? {} : { endUnknown: true as const }),
    });
  return spans;
}
