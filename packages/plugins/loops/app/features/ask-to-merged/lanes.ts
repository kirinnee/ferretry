/**
 * WHERE A TASK WAS, MOMENT BY MOMENT. The board records no "lane moved" event, so the lane is replayed from the events that
 * carry one and from `assigned`, which carries none. The one rule that names a lane from a stage is Board's `workLaneOf`; the
 * lane an event RECORDED is used as recorded and never worked out again.
 *
 * WHICH EVENTS MOVE THE LANE (every kind of `TaskEvent`, in `board/contract/wire.ts`):
 *   created (laneId) · triaged (lane) · staged (lane) · superseded (lane) · refiled (toLane)  → the lane the event recorded
 *   dropped                                                                                   → Done (a drop writes no `staged`)
 *   assigned                                                                                  → splits Ready from Doing, only while the stage is `work`
 *   note, clarified, linked, depended, undepended, blocked, unblocked, field-edited, file-claimed, file-released, ordered,
 *   reparented, spec-written, spec-approved                                                   → none
 *
 * Pure and total. Segments never overlap and add up to the whole age of the task (`start` to `end`): a stretch before the oldest
 * event that was read, and a last stretch the events cannot explain (the scheduler parks or lifts a task with only a note), is
 * a segment of lane `null`, which a reader says as "not known".
 */
import { type CardStage, type TaskEvent, type WorkLaneId, workLaneOf } from '@ferretry/plugin-board/contract';

export interface LaneSegment {
  /** `null`: nobody recorded where the task was. */
  readonly lane: WorkLaneId | null;
  readonly from: number;
  readonly to: number;
}

/** A ferret on the task: from when (`null`: from its birth, which only the ferret's own record says) to when (`null`: still on it). */
export interface AssignedSpan {
  readonly ferret: string;
  readonly from: number | null;
  readonly to: number | null;
}

const at = (event: TaskEvent): number => Date.parse(event.at);

/** Oldest first, by the sequence number (the order the board wrote them in), never by the clock. */
const inOrder = (events: readonly TaskEvent[]): readonly TaskEvent[] => [...events].sort((a, b) => a.seq - b.seq);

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
  const close = (until: number): void => {
    const to = Math.min(Math.max(until, cursor), end);
    if (to > cursor) {
      const last = out.at(-1);
      if (last !== undefined && last.lane === lane && last.to === cursor) out[out.length - 1] = { ...last, to };
      else out.push({ lane, from: cursor, to });
    }
    cursor = Math.max(cursor, to);
  };
  for (const event of inOrder(events)) {
    close(at(event));
    switch (event.type) {
      case 'created':
        lane = event.laneId;
        stage = null;
        break;
      case 'triaged':
        lane = event.lane;
        break;
      case 'superseded':
        lane = event.lane;
        stage = 'spec';
        break;
      case 'refiled':
        lane = event.toLane;
        stage = null;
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
  }
  close(end);
  // A stored lane the events do not reach (a note-only move): the stretch they cannot explain is not known. Proving is not recorded.
  const stored = range.current === 'proving' ? 'built' : range.current;
  const last = out.at(-1);
  if (stored !== undefined && lane !== null && lane !== stored && last !== undefined)
    out[out.length - 1] = { ...last, lane: null };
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
  let open: { ferret: string; from: number | null } | null =
    first === undefined || first.from === null ? null : { ferret: first.from, from: null };
  for (const event of moves) {
    const when = at(event);
    if (open !== null) spans.push({ ferret: open.ferret, from: open.from, to: Math.max(when, open.from ?? when) });
    open = event.to === null ? null : { ferret: event.to, from: when };
  }
  if (open === null && assignee !== null) {
    const started = ordered.filter(event => event.type === 'staged' && event.to === 'work').at(-1);
    open = { ferret: assignee, from: started === undefined ? null : at(started) };
  }
  if (open !== null) spans.push({ ferret: open.ferret, from: open.from, to: null });
  return spans;
}
