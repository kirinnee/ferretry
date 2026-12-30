/**
 * WHICH TIME OF WHICH FERRET BELONGS TO THIS TASK. A ferret can hold several tasks, and it can start helpers for any of them, so each
 * stretch of its life is put in one of three places: this task, another one (left out), or NOT PLACED (it worked on both at once).
 * Nothing is shared out by a guess. Pure.
 */
import { joinRanges, overlapOf, type Range, type Stretch } from './clock.ts';
import { activeOf, type Hold, workAt } from './story.ts';

export interface Placed {
  readonly ferret: string;
  /** Its time on this task, and its time that belongs to several at once: each in order and apart, and never the same moment twice. */
  readonly here: readonly Range[];
  readonly several: readonly Range[];
  /** What it held of this task and when; a helper with no task of its own has the holds of the ferret that started it. */
  readonly holds: readonly Hold[];
}

/** What is left of `ranges` without `without`; both in order and apart. */
export function minus(ranges: readonly Range[], without: readonly Range[]): readonly Range[] {
  return ranges.flatMap(range => {
    const out: Range[] = [];
    let cursor = range.from;
    for (const cut of without) {
      if (cut.to <= cursor || cut.from >= range.to) continue;
      if (cut.from > cursor) out.push({ from: cursor, to: cut.from });
      cursor = Math.max(cursor, cut.to);
    }
    if (cursor < range.to) out.push({ from: cursor, to: range.to });
    return out;
  });
}

/**
 * The ferrets that held the task or a part of it. `mine`: their holds in this task and below it; `others`: their holds in every other task.
 * While this one stands still and another is worked on, the ferret was at the other; while both are worked on, nobody can say.
 */
export function placeHolders(mine: readonly Hold[], others: readonly Hold[]): readonly Placed[] {
  return [...new Set(mine.map(({ ferret }) => ferret))].map(ferret => {
    const holds = mine.filter(hold => hold.ferret === ferret);
    const held = joinRanges(holds);
    const atThis = joinRanges(holds.flatMap(activeOf));
    const atOthers = joinRanges(others.filter(hold => hold.ferret === ferret).flatMap(activeOf));
    return { ferret, here: minus(held, atOthers), several: joinRanges(overlapOf(atThis, atOthers)), holds };
  });
}

/** A helper as Ferrets knows it. */
export interface Helper {
  readonly id: string;
  readonly parent: string;
  readonly createdAt: number;
  /** When it stopped; absent while it runs. */
  readonly endedAt?: number;
  /** The task it was started on, when its lead named one. */
  readonly task?: string;
}

const holdsMoment = (ranges: readonly Range[], when: number): boolean =>
  ranges.some(({ from, to }) => when >= from && when < to);

/**
 * The helpers that worked for this task, nearest first (`helpers` is in that order, so a helper's own helpers find it placed already).
 * One started on a task of this family is this task's; one that has another task is not. One with no task at all belongs where the ferret
 * that started it was at that moment.
 */
export function placeHelpers(
  holders: readonly Placed[],
  helpers: readonly Helper[],
  family: ReadonlyMap<string, readonly Hold[]>,
  busyElsewhere: ReadonlySet<string>,
  whole: Range,
): readonly Placed[] {
  const placed = new Map(holders.map(each => [each.ferret, each] as const));
  for (const helper of helpers) {
    if (placed.has(helper.id)) continue;
    const life = overlapOf([{ from: helper.createdAt, to: helper.endedAt ?? whole.to }], [whole]);
    if (life.length === 0) continue;
    const ownTask = helper.task === undefined ? undefined : family.get(helper.task);
    if (ownTask !== undefined) {
      placed.set(helper.id, { ferret: helper.id, here: life, several: [], holds: ownTask });
      continue;
    }
    const lead = placed.get(helper.parent);
    if (helper.task !== undefined || busyElsewhere.has(helper.id) || lead === undefined) continue;
    if (holdsMoment(lead.here, helper.createdAt))
      placed.set(helper.id, { ferret: helper.id, here: life, several: [], holds: lead.holds });
    else if (holdsMoment(lead.several, helper.createdAt))
      placed.set(helper.id, { ferret: helper.id, here: [], several: life, holds: lead.holds });
  }
  return [...placed.values()].filter(({ here, several }) => here.length + several.length > 0);
}

/**
 * What a ferret's thinking and writing is called, stretch by stretch over `whole`: cut wherever one of its holds begins, ends or moves to
 * another lane, so each piece has one name. Where it held two parts of the task, the one that was worked on names it, the newest of those.
 */
export function namesOf(holds: readonly Hold[], whole: Range, reviews: boolean): readonly Stretch[] {
  if (whole.to <= whole.from) return [];
  if (reviews) return [{ part: 'reviewing', ...whole }];
  const active = holds.map(hold => ({ hold, active: activeOf(hold) }));
  const edges = new Set([whole.from, whole.to]);
  for (const { from, to, lanes } of holds)
    for (const edge of [from, to, ...lanes.map(lane => lane.to)])
      if (edge > whole.from && edge < whole.to) edges.add(edge);
  const cuts = [...edges].sort((a, b) => a - b);
  return cuts.slice(1).map((to, index) => {
    const from = cuts[index] as number;
    const there = active.filter(({ hold }) => from >= hold.from && from < hold.to);
    const at = there.findLast(each => holdsMoment(each.active, from)) ?? there.at(-1);
    return { part: at === undefined ? 'other-work' : workAt(at.hold, from), from, to };
  });
}
