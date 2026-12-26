/**
 * EVERY STOP NEEDS SOMEBODY WHO TAKES IT OVER: the open points, and the ladder that climbs from a ferret's parent to the owner.
 *
 * Pure. The shapes and the one number are `contract/stops.ts`; what is kept is `contract/stops-state.ts`. The service
 * (`stop-ladder-service.ts`) reads the fleet, sends the questions, raises the owner's item and sends the events; everything that
 * DECIDES is here, so the clock, the order of parents and who may answer are proved by rows and not by a run.
 *
 * - A point is written BEFORE the act ({@link reportStop}) and is idempotent by its key: a key that is already acked or settled stays so.
 * - The parent is asked, then the one above it, at most {@link STOP_MAX_STEPS} of them; each has {@link STOP_STEP_MS} counted from the
 *   ASKING, and {@link STOP_REACHES_OWNER_WITHIN_MS} after the stop is a HARD end whatever the steps did.
 * - A parent that is ended, stopped, at its limit, waiting for an answer, or part of the same stop is passed over AT ONCE, and is never
 *   started by the question. A line that ends at a person driving the ferret is the owner.
 * - A stop of finished work is told once, needs no ack, and never climbs to the owner.
 */
import type {
  NeedsOwnerWhy,
  Stop,
  StopOutcome,
  StopParentState,
  StopRead,
  StopQuestionItem,
} from '../../contract/stops.ts';
import {
  parentCanBeAsked,
  STOP_MAX_STEPS,
  STOP_ONE_MESSAGE_WINDOW_MS,
  STOP_STEP_MS,
  stopIsLate,
  stopStepIsOver,
} from '../../contract/stops.ts';
import {
  EMPTY_STOPS,
  StopPointSchema,
  StopsMemorySchema,
  type StopAsked,
  type StopPoint,
  type StopsFile,
} from '../../contract/stops-state.ts';
import { instantMs, isoFromMs } from './time.ts';

export type StopsMemory = StopsFile;
export { EMPTY_STOPS };

/** How long an acked or settled point is remembered (so a plugin that reports it again after a restart finds it closed). */
export const STOP_CLOSED_KEPT_MS = 30 * 24 * 60 * 60_000;
/** The most points kept: past this the oldest CLOSED ones go first (an open one is never dropped). */
export const STOP_POINTS_MAX = 500;

/** The stored memory, or the empty one when it is missing or damaged: a damaged file is the narrower reading, no point is open. */
export function parseStopsMemory(raw: unknown): StopsMemory {
  const parsed = StopsMemorySchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  // One point the schema refuses must not erase the others: each is read on its own, and a bad one goes to the owner alone.
  const file = raw as { next?: unknown; points?: unknown } | null | undefined;
  if (
    typeof file !== 'object' ||
    file === null ||
    typeof file.points !== 'object' ||
    file.points === null ||
    typeof file.next !== 'number'
  )
    return EMPTY_STOPS;
  const points: Record<string, StopPoint> = {};
  for (const [key, each] of Object.entries(file.points)) {
    const kept = StopPointSchema.safeParse(each);
    if (kept.success) {
      points[key] = kept.data;
      continue;
    }
    const bad = each as { asked?: unknown; openedAt?: unknown };
    const cut = StopPointSchema.safeParse({
      ...(each as object),
      asked: Array.isArray(bad.asked) ? bad.asked.slice(0, 3) : [],
      passedOver: undefined,
      state: 'needs-owner',
      outcome: 'needs-owner',
      needsOwner: { by: 'no-parent' },
      at: bad.openedAt,
    });
    if (cut.success) points[key] = cut.data;
  }
  const salvaged = StopsMemorySchema.safeParse({ format: 1, next: file.next, points });
  return salvaged.success ? salvaged.data : EMPTY_STOPS;
}

const nowIso = (nowMs: number) => isoFromMs(nowMs) as StopPoint['openedAt'];

// ── the points ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * Opens the point of a stop: idempotent by `stop.key` (the same key answers the same number, whatever its state). The number is
 * `memory.next`, which only grows, so a number is never used again.
 */
export function reportStop(
  memory: StopsMemory,
  stop: Stop,
  nowMs: number,
): { readonly memory: StopsMemory; readonly number: number; readonly created: boolean } {
  const kept = memory.points[stop.key];
  if (kept !== undefined) {
    // A stop opened by the build before has no chain facts: a report that brings them gives the point its facts (written to their file).
    const brings =
      (kept.stop.tellLeads === undefined && stop.tellLeads !== undefined) ||
      (kept.stop.ownerHasItem === undefined && stop.ownerHasItem !== undefined);
    if (!brings) return { memory, number: kept.number, created: false };
    const facts = {
      ...(stop.tellLeads === undefined ? {} : { tellLeads: stop.tellLeads }),
      ...(stop.ownerHasItem === undefined ? {} : { ownerHasItem: stop.ownerHasItem }),
    };
    return {
      memory: withPoint(memory, { ...kept, stop: { ...kept.stop, ...facts } }),
      number: kept.number,
      created: true,
    };
  }
  const point: StopPoint = { number: memory.next, stop, openedAt: nowIso(nowMs), state: 'open', asked: [] };
  return {
    memory: { ...memory, next: memory.next + 1, points: { ...memory.points, [stop.key]: point } },
    number: point.number,
    created: true,
  };
}

/** The plugin says it is over by itself. An unknown or already closed key: nothing. */
export function settleStop(memory: StopsMemory, key: string, why: string, nowMs: number): StopsMemory {
  const point = memory.points[key];
  if (point === undefined || point.state === 'settled') return memory;
  return withPoint(memory, { ...point, state: 'settled', settled: why, closedAt: nowIso(nowMs) });
}

function withPoint(memory: StopsMemory, point: StopPoint): StopsMemory {
  return { ...memory, points: { ...memory.points, [point.stop.key]: point } };
}

/** The point with a number, if any. */
export function pointOf(memory: StopsMemory, number: number): StopPoint | undefined {
  return Object.values(memory.points).find(point => point.number === number);
}

/** What `read` says about one point. */
export function pointRead(point: StopPoint): StopRead {
  return {
    key: point.stop.key,
    id: point.number,
    state: point.state,
    openedAt: point.openedAt,
    asked: point.asked.map(each => each.name),
    ...(point.by === undefined ? {} : { by: point.by }),
    ...(point.byName === undefined ? {} : { byName: point.byName }),
    ...(point.words === undefined ? {} : { words: point.words }),
    ...(point.at === undefined ? {} : { at: point.at }),
    ...(point.outcome === undefined ? {} : { outcome: point.outcome }),
    ...(point.amountUsd === undefined ? {} : { amountUsd: point.amountUsd }),
    ...(point.needsOwner === undefined ? {} : { needsOwner: point.needsOwner }),
    ...(point.stop.ownerOnly === true ? { ownerOnly: true as const } : {}),
    ...(point.settled === undefined ? {} : { settled: point.settled }),
  };
}

/** The reads of the keys asked for; a key that was never reported is simply absent. */
export function readStops(memory: StopsMemory, keys: readonly string[]): readonly StopRead[] {
  return keys.flatMap(key => {
    const point = memory.points[key];
    return point === undefined ? [] : [pointRead(point)];
  });
}

/** Points that wait on somebody: open, or waiting for the owner. */
export const isLive = (point: StopPoint): boolean => point.state === 'open' || point.state === 'needs-owner';

/** Old closed points leave, and past the cap the oldest closed ones; an open point is never dropped. */
export function pruneStops(memory: StopsMemory, nowMs: number): StopsMemory {
  const keep = Object.entries(memory.points).filter(([, point]) => {
    if (isLive(point)) return true;
    const closed = instantMs(point.closedAt ?? point.at ?? point.openedAt) ?? nowMs;
    return nowMs - closed < STOP_CLOSED_KEPT_MS;
  });
  let kept = keep;
  if (kept.length > STOP_POINTS_MAX) {
    const closed = kept
      .filter(([, point]) => !isLive(point))
      .sort(([, a], [, b]) => (instantMs(a.closedAt ?? a.openedAt) ?? 0) - (instantMs(b.closedAt ?? b.openedAt) ?? 0));
    const drop = new Set(closed.slice(0, kept.length - STOP_POINTS_MAX).map(([key]) => key));
    kept = kept.filter(([key]) => !drop.has(key));
  }
  return kept.length === Object.keys(memory.points).length ? memory : { ...memory, points: Object.fromEntries(kept) };
}

// ── the parents ───────────────────────────────────────────────────────────────────────────────────────────────────

/** One parent in the line above a stop, nearest first. */
export interface ParentLook {
  readonly id: string;
  readonly name: string;
  readonly state: StopParentState;
  /** A person drives this ferret: the last one asked, told through its ordinary message queue; one that cannot be written to is passed over at once. */
  readonly person?: true;
}

/**
 * The line above a stop: the parents in order, and where it ends: at a person driving a ferret (the owner), or nowhere more is
 * known (a record that is no longer held ends the line the same way: the owner).
 */
export interface ParentLine {
  readonly parents: readonly ParentLook[];
  readonly endsAtPerson: boolean;
}

/** What the ladder reads and nothing else. `undefined` from `lineOf`: it could not be read now, so nothing changes this look. */
export interface LadderLook {
  readonly nowMs: number;
  lineOf(point: StopPoint): ParentLine | undefined;
  /** What the stop's ferrets are now: all stopped, all running, or neither (or none named). */
  ferretsNow(point: StopPoint): 'stopped' | 'running' | 'mixed';
  /** Its ferrets were read running at two looks in a row (a ferret that only blinks for one look closes nothing). Absent: yes. */
  runningSteady?(point: StopPoint): boolean;
}

// ── the ladder ────────────────────────────────────────────────────────────────────────────────────────────────────

/** A question to put to one parent: the points it is about (in number order). */
export interface StopQuestion {
  readonly parent: ParentLook;
  readonly numbers: readonly number[];
}

export interface LadderPlan {
  readonly memory: StopsMemory;
  readonly questions: readonly StopQuestion[];
}

/** How many parents a point remembers it passed over (the stores and the owner's reason both hold at most this many). */
const PASSED_OVER_MAX = 10;

type PassedOver = NonNullable<StopPoint['passedOver']>;

/**
 * One entry PER PARENT, with its newest state; the first ten are kept. A line of sixteen generations, or one lead that changes its state
 * again and again, can never make a write the store refuses (which would stop the ladder for every stop).
 */
function withPassed(list: PassedOver, entry: PassedOver[number]): PassedOver {
  const at = list.findIndex(each => each.name === entry.name);
  if (at >= 0) return list.map((each, index) => (index === at ? entry : each));
  return list.length >= PASSED_OVER_MAX ? list : [...list, entry];
}

/**
 * A point the store would refuse (whatever made it so) goes straight to the owner with the words "no parent", cut down to what always
 * fits, so one bad point never holds the others: every point that is fine is kept as it is. `memory` itself when none is bad.
 */
export function isolateBadPoints(memory: StopsMemory, nowMs: number): StopsMemory {
  let next = memory;
  for (const point of Object.values(memory.points)) {
    if (StopPointSchema.safeParse(point).success) continue;
    next = withPoint(next, {
      ...point,
      asked: point.asked.slice(0, 3),
      passedOver: undefined,
      state: 'needs-owner',
      needsOwner: { by: 'no-parent' },
      outcome: 'needs-owner',
      at: nowIso(nowMs),
    });
  }
  return next;
}

/** What the last asked one that passed the stop UP said, as the owner's reason: it is what the program shows, the ferret never reaches the owner itself. */
function passedUpWhy(point: StopPoint): NeedsOwnerWhy | undefined {
  const passed = [...point.asked].reverse().find(each => each.passedUp !== undefined);
  if (passed?.passedUp === undefined) return undefined;
  return {
    by: 'asked',
    ferret: passed.ferret,
    name: passed.name,
    words: passed.passedUp.words,
    ...(passed.passedUp.amountUsd === undefined ? {} : { amountUsd: passed.passedUp.amountUsd }),
  };
}

function needsOwner(point: StopPoint, why: NeedsOwnerWhy, nowMs: number): StopPoint {
  return { ...point, state: 'needs-owner', needsOwner: why, outcome: 'needs-owner', at: nowIso(nowMs) };
}

/**
 * One look of the ladder over every live point: which parents are to be asked now (grouped by parent, one message each), and the
 * points that now wait for the owner. A point is judged on its own clock; a parent asked about several points gets ONE question.
 */
export function planLadder(memory: StopsMemory, look: LadderLook): LadderPlan {
  const { nowMs } = look;
  let next = memory;
  const wanted = new Map<string, { parent: ParentLook; numbers: number[] }>();
  // A stop that has already reached the owner closes too when its ferret was SEEN stopped and runs again: the owner's item loses its line.
  for (const waiting of Object.values(memory.points)) {
    if (waiting.state !== 'needs-owner' || waiting.stop.kind !== 'stopped') continue;
    if (waiting.stop.finished === true || waiting.stop.ownerCard !== undefined) continue;
    const now = look.ferretsNow(waiting);
    // At the owner a ferret that runs for two looks has gone on again. One never SEEN stopped counts only after a whole step: the Warden's
    // own stops write the point BEFORE the act, and a polite stop takes 10 to 20 s to land, so a ferret that still runs a few looks later
    // may be about to be stopped; after ten minutes no act can still be under way.
    const stopAt = instantMs(waiting.stop.at) ?? instantMs(waiting.openedAt) ?? nowMs;
    if (
      now === 'running' &&
      (waiting.sawStopped === true || nowMs - stopAt >= STOP_STEP_MS) &&
      look.runningSteady?.(waiting) !== false
    )
      next = withPoint(next, { ...waiting, state: 'settled', settled: 'it runs again', closedAt: nowIso(nowMs) });
    else if (now === 'stopped' && waiting.sawStopped !== true) next = withPoint(next, { ...waiting, sawStopped: true });
  }
  for (const original of Object.values(memory.points)) {
    if (original.state !== 'open') continue;
    let point = original;
    const stopAt = instantMs(point.stop.at) ?? instantMs(point.openedAt) ?? nowMs;
    // A stop that is only told (finished work) climbs nowhere: it asks one parent once, and is over.
    if (point.stop.finished === true) {
      if (point.asked.length > 0) {
        next = withPoint(next, { ...point, state: 'settled', settled: 'told once', closedAt: nowIso(nowMs) });
        continue;
      }
    } else if (point.stop.kind === 'stopped') {
      const now = look.ferretsNow(point);
      // Starting or moving the ferret again IS taking it over, but only once it was seen stopped (the act may still be under way).
      // A point that is already past its hard end (a file kept from before an update stepped back and forward) was not under way any more.
      if (
        now === 'running' &&
        (point.sawStopped === true || stopIsLate(stopAt, nowMs)) &&
        look.runningSteady?.(point) !== false
      ) {
        next = withPoint(next, { ...point, state: 'settled', settled: 'it runs again', closedAt: nowIso(nowMs) });
        continue;
      }
      if (now === 'stopped' && point.sawStopped !== true) {
        point = { ...point, sawStopped: true };
        next = withPoint(next, point);
      }
    }
    const line = look.lineOf(point);
    const finished = point.stop.finished === true;
    // The hard end: 30 minutes after the stop, whatever the steps did. Finished work has none: it never climbs.
    if (!finished && stopIsLate(stopAt, nowMs)) {
      // After a long pause of the Warden every point is past its hard end at the first look. A ferret that reads running only once so far may
      // be a blink: the next look decides (it settles the point as "it runs again" when it still runs), so the owner is not shown it for a moment.
      // One that is stopped, or mixed, has no such doubt and goes to the owner now.
      if (
        point.stop.kind === 'stopped' &&
        look.ferretsNow(point) === 'running' &&
        look.runningSteady?.(point) === false
      )
        continue;
      next = withPoint(next, needsOwner(point, passedUpWhy(point) ?? whyNobody(point, line), nowMs));
      continue;
    }
    if (line === undefined) continue; // not readable now: the next look decides
    let passed: PassedOver = [...(point.passedOver ?? [])];
    const pending = point.asked.at(-1);
    if (pending !== undefined && pending.passedUp === undefined && !stopStepIsOver(instantMs(pending.at) ?? 0, nowMs)) {
      // The asked parent still has its step; but one that can no longer read (ended, limited, waiting) is passed over at once.
      const still = line.parents.find(parent => parent.id === pending.ferret);
      if (still !== undefined && parentCanBeAsked(still.state)) continue;
    }
    const askedIds = new Set<string>(point.asked.map(each => each.ferret));
    // The last step ran out (or its parent can no longer read) and no step is left: the owner.
    if (point.asked.length >= STOP_MAX_STEPS) {
      if (!finished) next = withPoint(next, needsOwner(point, passedUpWhy(point) ?? whyNobody(point, line), nowMs));
      continue;
    }
    let target: ParentLook | undefined;
    for (const parent of line.parents) {
      if (askedIds.has(parent.id)) continue;
      // The person's surface could not be written to: go on up at once, never wait a step for it.
      if (parent.person === true && passed.some(each => each.name === parent.name)) continue;
      if (parentCanBeAsked(parent.state)) {
        target = parent;
        break;
      }
      passed = withPassed(passed, { name: parent.name, state: parent.state as Exclude<StopParentState, 'ready'> });
    }
    if (target === undefined) {
      const settleAfterTold = finished;
      if (settleAfterTold) {
        next = withPoint(next, {
          ...point,
          passedOver: passed,
          state: 'settled',
          settled: 'nobody to tell',
          closedAt: nowIso(nowMs),
        });
        continue;
      }
      // Nobody left to ask, and the one asked last has run out of its step (or cannot read any more): the owner.
      next = withPoint(
        next,
        needsOwner(
          { ...point, passedOver: passed },
          passedUpWhy(point) ?? whyNobody({ ...point, passedOver: passed }, line),
          nowMs,
        ),
      );
      continue;
    }
    if (JSON.stringify(passed) !== JSON.stringify(point.passedOver ?? []))
      next = withPoint(next, { ...point, passedOver: passed });
    // Stops of one moment are ONE message: it is put once the oldest of them is a minute old.
    if (nowMs - (instantMs(point.openedAt) ?? nowMs) < STOP_ONE_MESSAGE_WINDOW_MS && point.asked.length === 0) continue;
    const slot = wanted.get(target.id) ?? { parent: target, numbers: [] };
    slot.numbers.push(point.number);
    wanted.set(target.id, slot);
  }
  return {
    memory: next,
    questions: [...wanted.values()].map(slot => ({ parent: slot.parent, numbers: slot.numbers.sort((a, b) => a - b) })),
  };
}

/** Why nobody took it: the parents that were passed over and could not be asked, the ones asked who did not answer, or no parent at all. */
function whyNobody(point: StopPoint, line: ParentLine | undefined): NeedsOwnerWhy {
  const passed = point.passedOver ?? [];
  // One that could not be written to for a whole step stands in both lists (it was never reached): it is not "asked: no answer".
  const reached = point.asked.filter(each => !passed.some(gone => gone.name === each.name));
  if (reached.length > 0) return { by: 'nobody-acked', asked: reached.map(each => each.name) };
  if (passed.length > 0) return { by: 'nobody-can', passedOver: passed };
  if (line === undefined || line.parents.length === 0) return { by: 'no-parent' };
  const cannot = line.parents.reduce<PassedOver>(
    (list, parent) =>
      parentCanBeAsked(parent.state)
        ? list
        : withPassed(list, { name: parent.name, state: parent.state as Exclude<StopParentState, 'ready'> }),
    [],
  );
  // A parent could have been asked but the stop was found past its hard end (reported late): nobody took it in time.
  return cannot.length < line.parents.length
    ? { by: 'nobody-acked', asked: [] }
    : { by: 'nobody-can', passedOver: cannot };
}

/** The question to a person-driven ferret could not be put (its surface is held, or it cannot be written to): it is passed over, and the line goes on at once. */
export function markPassedOver(memory: StopsMemory, question: StopQuestion): StopsMemory {
  let next = memory;
  for (const number of question.numbers) {
    const point = pointOf(next, number);
    if (point === undefined || point.state !== 'open') continue;
    const passed = point.passedOver ?? [];
    if (passed.some(each => each.name === question.parent.name)) continue;
    next = withPoint(next, {
      ...point,
      passedOver: withPassed(passed, { name: question.parent.name, state: 'waiting-for-an-answer' }),
    });
  }
  return next;
}

/** The question was put to `parent` about `numbers`: each point records who was asked, and when (the step counts from now). */
export function markAsked(memory: StopsMemory, question: StopQuestion, nowMs: number): StopsMemory {
  let next = memory;
  const asked: StopAsked = {
    ferret: question.parent.id as StopAsked['ferret'],
    name: question.parent.name,
    at: nowIso(nowMs),
  };
  for (const number of question.numbers) {
    const point = pointOf(next, number);
    if (point === undefined || point.state !== 'open') continue;
    if (point.asked.some(each => each.ferret === asked.ferret && each.at === asked.at)) continue;
    // Asked now: it is no longer one that was passed over unreached.
    const passed = (point.passedOver ?? []).filter(each => each.name !== asked.name);
    next = withPoint(next, {
      ...point,
      asked: [...point.asked, asked],
      ...(point.passedOver === undefined ? {} : { passedOver: passed }),
    });
  }
  return next;
}

/** The items of the question a parent gets, for {@link stopQuestion}. */
/** What the one asked before said when it passed the stop UP, for the next one's question. */
function passedUpOf(point: StopPoint): { passedUp?: { name: string; words: string } } {
  const passed = [...point.asked].reverse().find(each => each.passedUp !== undefined);
  return passed?.passedUp === undefined ? {} : { passedUp: { name: passed.name, words: passed.passedUp.words } };
}

export function questionItems(memory: StopsMemory, numbers: readonly number[]): readonly StopQuestionItem[] {
  return numbers.flatMap(number => {
    const point = pointOf(memory, number);
    if (point === undefined) return [];
    const { stop } = point;
    return [
      {
        id: point.number,
        kind: stop.kind,
        by: stop.by,
        ferrets: stop.ferrets.map(each => each.name),
        ...(stop.moreFerrets === undefined ? {} : { moreFerrets: stop.moreFerrets }),
        ...(stop.subject === undefined ? {} : { subject: stop.subject }),
        sentence: stop.sentence,
        canDo: stop.canDo,
        ...(stop.finished === true ? { finished: true } : {}),
        ...(stop.ownerOnly === true ? { ownerOnly: true } : {}),
        ...passedUpOf(point),
        ...(stop.ownerCard === undefined ? {} : { aboutMoney: true }),
      },
    ];
  });
}

// ── the answer ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Who answers: a ferret (its id; its login is what says so, never its words) or the owner. */
export type StopAnswerer =
  | { readonly kind: 'owner' }
  | {
      readonly kind: 'ferret';
      readonly id: string;
      readonly name: string;
      readonly isAbove: (askedFerret: string) => boolean;
    };

export interface StopAck {
  readonly numbers: readonly number[];
  readonly outcome: StopOutcome;
  readonly words: string;
  readonly amountUsd?: number;
}

export interface StopAckResult {
  readonly memory: StopsMemory;
  readonly taken: readonly number[];
  /** The numbers of `taken` that were only passed UP. */
  readonly passedUp: readonly number[];
  readonly refused: readonly { readonly id: number; readonly why: string }[];
}

/**
 * Takes the stops named by `ack` over, for the ones the answerer may answer: the ferret asked, a ferret ABOVE one asked, or the owner.
 * A late answer of a parent asked before counts, also when the point already waits for the owner (then nobody waits for the owner any
 * more). An ack of the owner on a point that waits for them closes it. A settled point, or one already taken, is refused.
 * `handled` on an `ownerOnly` stop takes it over for the LADDER only (its reads say `ownerOnly`; see `ownerStillNeeded`).
 */
export function ackStops(memory: StopsMemory, ack: StopAck, who: StopAnswerer, nowMs: number): StopAckResult {
  let next = memory;
  const taken: number[] = [];
  const passedUpNumbers: number[] = [];
  const refused: { id: number; why: string }[] = [];
  for (const number of ack.numbers) {
    const point = pointOf(next, number);
    if (point === undefined) {
      refused.push({ id: number, why: 'there is no such stop' });
      continue;
    }
    if (point.state === 'settled') {
      refused.push({ id: number, why: 'it is over already' });
      continue;
    }
    if (point.state === 'acked') {
      refused.push({
        id: number,
        why: `it is taken over already${point.byName === undefined ? '' : ` by ${point.byName}`}`,
      });
      continue;
    }
    const mayAnswer =
      who.kind === 'owner' ||
      point.asked.some(each => each.ferret === who.id || who.isAbove(each.ferret)) ||
      (point.stop.lead !== undefined && (point.stop.lead === who.id || who.isAbove(point.stop.lead)));
    if (!mayAnswer) {
      refused.push({ id: number, why: 'it was not asked of you' });
      continue;
    }
    if (point.stop.finished === true) {
      refused.push({ id: number, why: 'it is finished work: no answer is needed' });
      continue;
    }
    const base = {
      ...point,
      at: nowIso(nowMs),
      words: ack.words,
      ...(ack.amountUsd === undefined ? {} : { amountUsd: ack.amountUsd }),
    };
    const name = who.kind === 'owner' ? 'you' : who.name;
    if (ack.outcome === 'needs-owner' && who.kind === 'ferret') {
      // A ferret never reaches the owner itself: it passes the stop UP (its step is over), and the program raises the item when no one is left.
      const passedUp = { words: ack.words, ...(ack.amountUsd === undefined ? {} : { amountUsd: ack.amountUsd }) };
      const mine = point.asked.findIndex(each => each.ferret === who.id);
      const last = point.asked.at(-1);
      // One above the last asked ends that step; one who is neither asked nor above it (the stop's own lead, late) gets an entry of its own
      // BEFORE the last one, so the step of the one still asked is not cut short.
      const aside = mine < 0 && last !== undefined && !who.isAbove(last.ferret);
      const index = mine >= 0 ? mine : point.asked.length - 1;
      const own = { ferret: who.id as StopAsked['ferret'], name: who.name, at: nowIso(nowMs), passedUp };
      // With every step used (the store holds at most STOP_MAX_STEPS) it takes the place of the OLDEST one, whose step is long over.
      const asked = aside
        ? point.asked.length >= STOP_MAX_STEPS
          ? [own, ...point.asked.slice(1, -1), last]
          : [...point.asked.slice(0, -1), own, last]
        : index >= 0
          ? point.asked.map((each, at) => (at === index ? { ...each, passedUp } : each))
          : [own];
      next = withPoint(next, { ...point, asked });
      passedUpNumbers.push(number);
    } else {
      next = withPoint(next, {
        ...base,
        state: 'acked',
        outcome: 'handled',
        by: who.kind === 'owner' ? 'owner' : (who.id as StopAsked['ferret']),
        byName: name,
        closedAt: nowIso(nowMs),
      });
    }
    taken.push(number);
  }
  return { memory: next, taken, passedUp: passedUpNumbers, refused };
}
