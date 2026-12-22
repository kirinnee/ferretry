/**
 * WHERE A CARD WAS, MOMENT BY MOMENT. The board records no "lane moved" event, so the lane is replayed from the events that
 * carry one (created, triaged, staged, superseded, refiled) and from `assigned`, which splits Ready from Doing. The one rule
 * that names a lane from a stage is Board's `workLaneOf`; nothing here repeats it.
 *
 * Pure and total. Segments never overlap and add up to the whole age of the task (`start` to `end`): a stretch before the
 * oldest event that was read (history cut off) is a segment of lane `null`, which a reader says as "not known".
 */
import { type TaskEvent, type WorkLaneId, workLaneOf } from '@ferretry/plugin-board/contract';

export interface LaneSegment {
  /** `null`: nobody recorded where the task was (the older history was not read). */
  readonly lane: WorkLaneId | null;
  readonly from: number;
  readonly to: number;
}

/** The ferret on the task over time, from the `assigned` events: who, from when, to when (`null` = still on it). */
export interface AssignedSpan {
  readonly ferret: string;
  readonly from: number;
  readonly to: number | null;
}

const at = (event: TaskEvent): number => Date.parse(event.at);

/** Oldest first, by the sequence number (the order the board wrote them in), never by the clock. */
const inOrder = (events: readonly TaskEvent[]): readonly TaskEvent[] => [...events].sort((a, b) => a.seq - b.seq);

/**
 * The lane stretches of a task between `start` and `end`. The time before the oldest event given (a history that was not read to
 * its first event) is one stretch of "not known".
 */
export function replayLanes(
  events: readonly TaskEvent[],
  range: { readonly start: number; readonly end: number },
): readonly LaneSegment[] {
  const { start, end } = range;
  const ordered = inOrder(events);
  const out: LaneSegment[] = [];
  let cursor = start;
  let lane: WorkLaneId | null = null;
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
  for (const event of ordered) {
    close(at(event));
    switch (event.type) {
      case 'created':
      case 'triaged':
      case 'superseded':
        lane = event.type === 'created' ? event.laneId : event.lane;
        break;
      case 'refiled':
        lane = event.toLane;
        break;
      case 'staged':
        lane = workLaneOf(event.to, { working, proving: false });
        break;
      case 'assigned':
        working = event.to !== null;
        // Only a task in the work stage is split by it; the same rule that names Ready or Doing names it again.
        if (lane === 'ready' || lane === 'doing') lane = workLaneOf('work', { working, proving: false });
        break;
      default:
        break;
    }
  }
  close(end);
  return out;
}

/** Who held the task and when, from its `assigned` events (the ferret named in `to` holds it until the next one). */
export function assignedSpans(events: readonly TaskEvent[]): readonly AssignedSpan[] {
  const spans: AssignedSpan[] = [];
  let open: { ferret: string; from: number } | null = null;
  for (const event of inOrder(events)) {
    if (event.type !== 'assigned') continue;
    const when = at(event);
    if (open !== null) spans.push({ ferret: open.ferret, from: open.from, to: Math.max(when, open.from) });
    open = event.to === null ? null : { ferret: event.to, from: when };
  }
  if (open !== null) spans.push({ ferret: open.ferret, from: open.from, to: null });
  return spans;
}
