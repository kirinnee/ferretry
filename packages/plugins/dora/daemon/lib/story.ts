/**
 * WHAT THE BOARD'S OWN HISTORY SAYS OF A TASK: when it began, how it stands, who held it when, and how often it came back. Pure: the
 * lanes and the holders are replayed by the Board's own rules (`replayLanes`, `assignedSpans`); nothing is worked out a second way here.
 */
import {
  assignedSpans,
  factsOf,
  type LaneSegment,
  replayLanes,
  type Task,
  type TaskEvent,
} from '@ferretry/plugin-board/contract';
import type { Wish, WishPart } from '../../contract/index.ts';
import { joinRanges, overlapOf, type Range, type Stretch } from './clock.ts';

const ms = (instant: string): number => Date.parse(instant);
const at = (event: TaskEvent): number => ms(event.at);

/** The stages a task is past its building in, and the ones it goes back to. */
const BUILT: ReadonlySet<string> = new Set(['built', 'proven', 'done']);
const BEFORE_BUILT: ReadonlySet<string> = new Set(['triage', 'discovery', 'spec', 'plans', 'work']);
const GIVEN_UP: ReadonlySet<string> = new Set(['dropped', 'superseded', 'failed']);

type Staged = Extract<TaskEvent, { readonly type: 'staged' }>;
const stagedOf = (task: Pick<Task, 'history'>): readonly Staged[] =>
  task.history.filter((event): event is Staged => event.type === 'staged').sort((a, b) => a.seq - b.seq);

export const startOf = (task: Task): { readonly at: number; readonly from: Wish['start']['from'] } => {
  const asked = factsOf(task).askedAt;
  const created = ms(task.createdAt);
  // The moment the board wrote down can lie after the task was made (a question first, then "yes, do it"): then the work was asked for there.
  return asked === undefined ? { at: created, from: 'task' } : { at: ms(asked), from: 'words' };
};

/** A move to before the building: a stage that says so, or a change of mind that replaced the plan. */
const wentBack = (event: TaskEvent): boolean =>
  event.type === 'superseded' || (event.type === 'staged' && BEFORE_BUILT.has(event.to));

/** An answer the owner gave to something that names the task. */
export interface OwnerReply {
  readonly at: number;
}

/** A yes that finishes a task is followed by its move to done within this long: the Board moves it when it hears the answer. */
const HEARD_WITHIN_MS = 10 * 60_000;

/**
 * How the task stands and where its clock stops. The yes is the owner's OWN: a move to done made by the owner, or the first answer to
 * something about the task after it was built. A task that is done without one says so.
 */
export function endOf(
  task: Task,
  replies: readonly OwnerReply[],
  now: number,
): { readonly at: number; readonly kind: Wish['end']['kind'] } {
  const moves = stagedOf(task);
  const { stage } = task.work;
  const into = (to: string): Staged | undefined => moves.findLast(move => move.to === to);
  if (task.dropped !== null) return { at: ms(task.dropped.at), kind: 'dropped' };
  if (GIVEN_UP.has(stage)) return { at: ms(into(stage)?.at ?? task.createdAt), kind: 'dropped' };
  if (!BUILT.has(stage)) return { at: now, kind: 'open' };
  const done = stage === 'done' ? into('done') : undefined;
  const doneAt = done === undefined ? undefined : at(done);
  const back = Math.max(0, ...task.history.filter(wentBack).map(({ seq }) => seq));
  const built = moves.find(move => move.to === 'built' && move.seq > back);
  const since = built === undefined ? (doneAt ?? now) - HEARD_WITHIN_MS : at(built);
  const yes = [...replies].sort((a, b) => a.at - b.at).find(reply => reply.at >= since);
  if (yes !== undefined) return { at: yes.at, kind: 'yes' };
  if (doneAt === undefined) return { at: now, kind: 'built' };
  return { at: doneAt, kind: done?.actor.kind === 'owner' ? 'yes' : 'done' };
}

/** How often it went back after it was built or done. */
export const cameBackOf = (task: Pick<Task, 'history'>): number =>
  task.history.filter(
    event =>
      (event.type === 'staged' || event.type === 'superseded') &&
      wentBack(event) &&
      event.from !== null &&
      BUILT.has(event.from),
  ).length;
export const planReplacedOf = (task: Pick<Task, 'history'>): number =>
  task.history.filter(event => event.type === 'superseded').length;

/** Whether the read reached the task's first event: a very long story is cut to its newest sixty moves. */
export const isWhole = (task: Pick<Task, 'history'>): boolean => task.history[0]?.type === 'created';

/** The stretches the task stood without a ferret because the machine had no room for one. */
export const noRoomOf = (task: Pick<Task, 'history'>, whole: Range): readonly Stretch[] => {
  const moves = stagedOf(task);
  return moves.flatMap((move, index) =>
    move.to === 'stalled'
      ? [
          {
            part: 'waiting-room' as const,
            from: at(move),
            to: moves[index + 1] === undefined ? whole.to : at(moves[index + 1] as Staged),
          },
        ]
      : [],
  );
};

/** The stretches it waited for another task: from the event that said so to the one that freed it. `still`: the tasks it waits for now. */
export const blockedOf = (
  task: Pick<Task, 'history'>,
  still: ReadonlySet<string>,
  whole: Range,
): readonly Stretch[] => {
  const since = new Map<string, number>();
  const out: Stretch[] = [];
  const free = (id: string, to: number): void => {
    const from = since.get(id);
    if (from !== undefined) out.push({ part: 'waiting-ferret', from, to });
    since.delete(id);
  };
  for (const event of [...task.history].sort((a, b) => a.seq - b.seq)) {
    if (event.type === 'depended' && !since.has(event.task.id)) since.set(event.task.id, at(event));
    if (event.type === 'undepended') free(event.task.id, at(event));
    if (event.type === 'unblocked' && event.on !== undefined) free(event.on.id, at(event));
  }
  for (const id of [...since.keys()]) if (still.has(id)) free(id, whole.to);
  return out;
};

/** One ferret on one task, from when to when, and what the task was at meanwhile. */
export interface Hold extends Range {
  readonly ferret: string;
  readonly task: string;
  readonly lanes: readonly LaneSegment[];
  /** Work that finds something out, whatever its lane. */
  readonly findsOut: boolean;
}

/** The lanes in which a ferret that holds a task is taken to work on it; `null` is a stretch the history does not explain. */
const ACTIVE: ReadonlySet<LaneSegment['lane']> = new Set<LaneSegment['lane']>(['discovery', 'spec', 'doing', null]);
const activeIn = (lanes: readonly LaneSegment[]): readonly Range[] =>
  joinRanges(lanes.filter(({ lane }) => ACTIVE.has(lane)));
export const activeOf = (hold: Hold): readonly Range[] => overlapOf([hold], activeIn(hold.lanes));

/**
 * Who held the task in `whole`: its assignee, and where it had none its owner (the Board's own reading of "no assignee"), but only while the
 * task was worked on: a lead owns many tasks that lie still, and what it does meanwhile is not theirs. The holds of one task never overlap.
 */
export function holdsOf(task: Task, whole: Range): readonly Hold[] {
  const lanes = replayLanes(task.history, {
    start: Math.min(ms(task.createdAt), whole.to),
    end: whole.to,
    current: task.laneId,
  });
  const lastEvent = Math.max(...task.history.map(at));
  const make = (ferret: string, from: number, to: number): Hold => ({
    ferret,
    task: task.id,
    from: Math.max(from, whole.from),
    to: Math.min(to, whole.to),
    lanes,
    findsOut: task.work.kind === 'find-out',
  });
  const assigned = assignedSpans(task.history, task.assignee).map(span =>
    // The Board can move the holder with a note alone; then nobody knows when it let go, and the last thing written is the latest it can be.
    make(span.ferret, span.from ?? whole.from, span.to ?? (span.endUnknown === true ? lastEvent : whole.to)),
  );
  const holds: Hold[] = [];
  const owned = (from: number, to: number): readonly Hold[] =>
    // Where nobody recorded what the task was at, an owner is not taken to have worked on it.
    overlapOf([{ from, to }], activeIn(lanes.filter(({ lane }) => lane !== null))).map(range =>
      make(task.owner, range.from, range.to),
    );
  let cursor = whole.from;
  for (const hold of [...assigned].sort((a, b) => a.from - b.from)) {
    const from = Math.max(hold.from, cursor);
    if (from > cursor) holds.push(...owned(cursor, from));
    if (hold.to > from) holds.push({ ...hold, from });
    cursor = Math.max(cursor, hold.to);
  }
  if (cursor < whole.to) holds.push(...owned(cursor, whole.to));
  return holds.filter(({ from, to }) => to > from);
}

/** What a ferret that thinks or writes at `when` does for the task it holds. */
export function workAt(hold: Hold, when: number): WishPart {
  const segment = hold.lanes.find(({ from, to }) => when >= from && when < to);
  switch (segment?.lane) {
    case 'new':
    case 'discovery':
      return 'finding-out';
    case 'spec':
      return 'planning';
    case 'ready':
    case 'doing':
      return hold.findsOut ? 'finding-out' : 'building';
    case 'built':
    case 'proving':
    case 'done':
      return 'finishing';
    default:
      return 'other-work';
  }
}
