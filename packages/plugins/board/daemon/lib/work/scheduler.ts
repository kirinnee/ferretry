/**
 * The scheduler: given the cards, the capacity and what is running, say who gets which card now
 * (work-model.md "Board and scheduling"). Pure: the same input and `now` give the same plan, in the same order.
 *
 * Rules, each with its reason:
 * - NEVER assign a card with an open block. A block is the owner's or another card's say-so that work cannot
 *   start; breaking it wastes a ferret.
 * - NEXT = highest effective priority, then the card that frees the most cards behind it, then the oldest. The
 *   order is a total order (ties end on the id), so two runs cannot disagree.
 * - LEAF cards go to helpers, parents stay with the lead. A ferret never picks its own card; the plan does.
 * - CAPACITY counts FERRETS, not cards, per project and for the machine, plus an optional USD per day. A helper
 *   is one ferret per card. A topic's lead is ONE ferret however many parent cards it holds, so a second
 *   parent of the same lead takes no new slot. A lead whose parents all still have unfinished children is only
 *   waiting on them: it works nothing, so it holds no slot (otherwise a tree would starve its own helpers: under
 *   cap 1 the lead would hold the only slot and its leaf could never run). A project with no capacity entry has
 *   none: its cards stall, they never run.
 * - OVER CAPACITY is STALLED, not failed: waiting is not a fault. Only a passed DEADLINE fails a card, while it
 *   is ready, stalled or running; a card blocked on something else is the blocker's problem, not a failure.
 * - A failed running card still holds its slot in this plan: it is a ferret that has not stopped yet. The next
 *   plan, after the caller stops it, reuses the slot.
 * - An EMERGENCY with no free slot may PAUSE one running card of lower priority, never kill it, and only when a
 *   pause is what is missing (not when the day's budget is spent). Each card is paused at most once per plan.
 */
import { epochMs, type Instant } from '@ferretry/std';
import { openBlocks } from './blocks.ts';
import { isFinished } from './finished.ts';
import { transitiveDependents, waitedOnBy } from './graph.ts';
import { effectivePriority, indexCards, PRIORITY_RANK, type CardIndex } from './priority.ts';
import type { Capacity, CardId, EffectivePriority, ScheduleInput, SchedulerCard } from './types.ts';

export interface Assignment {
  readonly card: CardId;
  readonly to: 'helper' | 'lead';
}
export interface Stalled {
  readonly card: CardId;
  readonly why: string;
}
export interface Failed {
  readonly card: CardId;
  readonly why: 'deadline passed';
}
export interface Preemption {
  /** The running card to pause (never kill). */
  readonly pause: CardId;
  /** The emergency card that takes its slot. */
  readonly for: CardId;
}
export interface Plan {
  readonly assign: readonly Assignment[];
  readonly stalled: readonly Stalled[];
  readonly failed: readonly Failed[];
  readonly preempt: readonly Preemption[];
}

const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** One card a ferret holds: a running one from the input, or one this plan has just assigned. */
interface Held {
  readonly card: SchedulerCard;
  readonly as: 'helper' | 'lead';
}

/** What a plan reads about the card tree, built once. */
interface Tree {
  readonly index: CardIndex;
  readonly children: ReadonlyMap<CardId, readonly CardId[]>;
}

function treeOf(cards: readonly SchedulerCard[]): Tree {
  const children = new Map<CardId, CardId[]>();
  for (const card of cards) {
    if (card.parent !== null) children.set(card.parent, [...(children.get(card.parent) ?? []), card.id]);
  }
  return { index: indexCards(cards), children };
}

/** Every card above `card`, nearest first. A loop or a missing parent ends the walk. */
function ancestorsOf(card: SchedulerCard, tree: Tree): SchedulerCard[] {
  const seen = new Set<CardId>([card.id]);
  const found: SchedulerCard[] = [];
  let parent = card.parent === null ? undefined : tree.index.get(card.parent);
  while (parent !== undefined && !seen.has(parent.id)) {
    seen.add(parent.id);
    found.push(parent);
    parent = parent.parent === null ? undefined : tree.index.get(parent.parent);
  }
  return found;
}

/** Whether some card below `card` has not finished: then `card` can only wait for it. */
function hasUnfinishedBelow(card: SchedulerCard, tree: Tree): boolean {
  const seen = new Set<CardId>([card.id]);
  const todo = [...(tree.children.get(card.id) ?? [])];
  for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    const below = tree.index.get(id);
    if (below === undefined) continue;
    if (!isFinished(below)) return true;
    todo.push(...(tree.children.get(id) ?? []));
  }
  return false;
}

/**
 * The ferret that holds `held`, as the key capacity counts, or `null` when it holds no slot. A helper is its own
 * ferret. A lead is the topic's one ferret (the card's `topic`, else the top of its tree), and only while it has a
 * parent it can work: a lead whose every held parent still has unfinished children is waiting, not working.
 */
function ferretKey(held: Held, tree: Tree): string | null {
  if (held.as === 'helper') return `helper:${held.card.id}`;
  if (hasUnfinishedBelow(held.card, tree)) return null;
  const top = ancestorsOf(held.card, tree).at(-1) ?? held.card;
  return `lead:${held.card.topic ?? top.id}`;
}

/** The ferrets that hold a slot in `scope` (one project, or the whole machine when `null`), minus the paused. */
function ferretsIn(scope: string | null, held: readonly Held[], paused: ReadonlySet<CardId>, tree: Tree): Set<string> {
  const keys = new Set<string>();
  for (const entry of held) {
    if (paused.has(entry.card.id) || (scope !== null && entry.card.project !== scope)) continue;
    const key = ferretKey(entry, tree);
    if (key !== null) keys.add(key);
  }
  return keys;
}

/** A card that would start if only a slot were free: the states a plan may assign. */
const isWaitingForSlot = (card: SchedulerCard): boolean => card.state === 'ready' || card.state === 'stalled';

function deadlinePassed(card: SchedulerCard, nowMs: number): boolean {
  return card.deadline !== null && nowMs > epochMs(card.deadline);
}

/** Money already reserved by cards assigned in this plan, per project and (under `null`) for the machine. */
type Reserved = ReadonlyMap<string | null, number>;

/** What `whyNotFit` reads: the plan's input and the state it has built so far. */
interface Situation {
  readonly input: ScheduleInput;
  readonly tree: Tree;
  readonly held: readonly Held[];
  readonly paused: ReadonlySet<CardId>;
  readonly reserved: Reserved;
}

/**
 * Why `card` cannot start under `now`, or `null` when it fits. The first reason that applies. A card takes a new
 * slot only when its ferret is not already counted (a lead already running the topic needs none).
 */
function whyNotFit(card: SchedulerCard, as: Held['as'], at: Situation): string | null {
  const { input } = at;
  const project: Capacity | undefined = Object.hasOwn(input.projects, card.project)
    ? input.projects[card.project]
    : undefined;
  if (project === undefined) return `no capacity is set for project ${card.project}`;
  const key = ferretKey({ card, as }, at.tree);
  const own = ferretsIn(card.project, at.held, at.paused, at.tree);
  const all = ferretsIn(null, at.held, at.paused, at.tree);
  // A new ferret needs a free slot; a card that adds none (a waiting or already-counted lead) only needs the
  // scope to be allowed to run anything at all.
  const full = (running: Set<string>, max: number): boolean =>
    key !== null && !running.has(key) ? running.size >= max : key === null && max === 0;
  if (full(own, project.maxRunning)) return `project is at capacity (${own.size} of ${project.maxRunning} running)`;
  if (full(all, input.machine.maxRunning)) {
    return `machine is at capacity (${all.size} of ${input.machine.maxRunning} running)`;
  }
  const cost = card.costUsd ?? 0;
  for (const [scope, capacity, label] of [
    [card.project, project, 'project'],
    [null, input.machine, 'machine'],
  ] as const) {
    if (capacity.usdPerDay === undefined) continue;
    const spent = (capacity.spentUsdToday ?? 0) + (at.reserved.get(scope) ?? 0);
    if (spent + cost > capacity.usdPerDay) {
      return `${label} daily budget would be passed ($${spent + cost} of $${capacity.usdPerDay})`;
    }
  }
  return null;
}

/** Whether the only thing missing is a free slot, i.e. pausing a running card would let `card` start. */
const isSlotShortage = (why: string): boolean => why.includes('at capacity');

/**
 * The running card an emergency may pause, or `null`. It must not itself be an emergency, must not be above the
 * emergency in its own tree (pausing the lead that owns it would stop the very work it is for), must free a slot
 * (its ferret holds no other unpaused card), must free what is full (the same project when the project is full,
 * any project when only the machine is), and is the lowest-ranked such card, newest first among equals: the
 * least important, least invested work yields first.
 */
function victimFor(card: SchedulerCard, why: string, at: Situation, failed: ReadonlySet<CardId>): SchedulerCard | null {
  const projectFull = why.startsWith('project');
  const above = new Set(ancestorsOf(card, at.tree).map(c => c.id));
  const rank = (c: SchedulerCard): number => PRIORITY_RANK[effectivePriority(c, at.tree.index)];
  const running = at.held.filter(entry => at.input.running.some(r => r.card === entry.card.id));
  const choices = running
    .filter(entry => !at.paused.has(entry.card.id) && !failed.has(entry.card.id) && !above.has(entry.card.id))
    .filter(entry => effectivePriority(entry.card, at.tree.index) !== 'emergency')
    .filter(entry => !projectFull || entry.card.project === card.project)
    .filter(entry => {
      const key = ferretKey(entry, at.tree);
      return key !== null && !ferretsIn(null, at.held, new Set([...at.paused, entry.card.id]), at.tree).has(key);
    })
    .map(entry => entry.card)
    .sort(
      (a, b) =>
        rank(a) - rank(b) || (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0) || byId(a.id, b.id),
    );
  return choices[0] ?? null;
}

/** Decide the next assignments. `now` is passed in; nothing here reads a clock. */
export function plan(input: ScheduleInput, now: Instant): Plan {
  const nowMs = epochMs(now);
  const tree = treeOf(input.cards);
  const { index } = tree;
  const dependents = waitedOnBy(input.cards);
  const runningIds = new Set(input.running.map(entry => entry.card));

  const failedIds = new Set(
    input.cards
      .filter(card => !isFinished(card) && deadlinePassed(card, nowMs))
      .filter(card => runningIds.has(card.id) || (isWaitingForSlot(card) && openBlocks(card).length === 0))
      .map(card => card.id),
  );

  const priorityOf = (card: SchedulerCard): EffectivePriority => effectivePriority(card, index);
  const freed = (card: SchedulerCard): number =>
    transitiveDependents(dependents, card.id).filter(id => !isFinished(index.get(id) as SchedulerCard)).length;
  const candidates = input.cards
    .filter(card => isWaitingForSlot(card) && !runningIds.has(card.id))
    .filter(card => openBlocks(card).length === 0 && !failedIds.has(card.id))
    .map(card => ({ card, rank: PRIORITY_RANK[priorityOf(card)], freed: freed(card) }))
    .sort(
      (a, b) =>
        b.rank - a.rank ||
        b.freed - a.freed ||
        (a.card.createdAt < b.card.createdAt ? -1 : a.card.createdAt > b.card.createdAt ? 1 : 0) ||
        byId(a.card.id, b.card.id),
    )
    .map(entry => entry.card);

  // A running id with no card is skipped, not trusted: `parseScheduleInput` refuses it, but this function is
  // total over its declared type, so a hand-built input degrades to "that ferret is unknown" and never throws.
  const held: Held[] = input.running.flatMap(entry => {
    const card = index.get(entry.card);
    return card === undefined ? [] : [{ card, as: entry.as }];
  });
  const reserved = new Map<string | null, number>();

  const assign: Assignment[] = [];
  const stalled: Stalled[] = [];
  const preempt: Preemption[] = [];
  const paused = new Set<CardId>();
  for (const card of candidates) {
    const as: Held['as'] = card.leaf ? 'helper' : 'lead';
    const at = (): Situation => ({ input, tree, held, paused, reserved });
    let why = whyNotFit(card, as, at());
    if (why !== null && isSlotShortage(why) && priorityOf(card) === 'emergency') {
      const victim = victimFor(card, why, at(), failedIds);
      if (victim !== null) {
        paused.add(victim.id);
        why = whyNotFit(card, as, at());
        if (why === null) preempt.push({ pause: victim.id, for: card.id });
        else paused.delete(victim.id); // pausing did not help: leave the victim running
      }
    }
    if (why === null) {
      held.push({ card, as });
      for (const scope of [card.project, null]) reserved.set(scope, (reserved.get(scope) ?? 0) + (card.costUsd ?? 0));
      assign.push({ card: card.id, to: as });
    } else {
      stalled.push({ card: card.id, why });
    }
  }

  const failed = [...failedIds].sort(byId).map((card): Failed => ({ card, why: 'deadline passed' }));
  return { assign, stalled, failed, preempt };
}
