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
 * - CAPACITY is a count of running cards per project and for the machine, plus an optional USD per day. Every
 *   running card holds one slot, helper or lead alike (a conservative reading of "helpers count": a ferret
 *   never holds two cards). A project with no capacity entry has none: its cards stall, they never run.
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

/** Running counts and money reserved, per project and for the machine. Local to one `plan` call. */
interface Usage {
  readonly slots: Map<string, number>;
  readonly usd: Map<string, number>;
}

/** The machine's key in `Usage`; a NUL cannot appear in a project id the schema accepts as a real name. */
const MACHINE = '\u0000machine';

/** A card that would start if only a slot were free: the states a plan may assign. */
const isWaitingForSlot = (card: SchedulerCard): boolean => card.state === 'ready' || card.state === 'stalled';

function deadlinePassed(card: SchedulerCard, nowMs: number): boolean {
  return card.deadline !== null && nowMs > epochMs(card.deadline);
}

/** Why `card` cannot start under the current usage, or `null` when it fits. The first reason that applies. */
function whyNotFit(card: SchedulerCard, input: ScheduleInput, usage: Usage): string | null {
  const project: Capacity | undefined = input.projects[card.project];
  if (project === undefined) return `no capacity is set for project ${card.project}`;
  const own = usage.slots.get(card.project) ?? 0;
  const all = usage.slots.get(MACHINE) ?? 0;
  if (own >= project.maxRunning) return `project is at capacity (${own} of ${project.maxRunning} running)`;
  if (all >= input.machine.maxRunning) return `machine is at capacity (${all} of ${input.machine.maxRunning} running)`;
  const cost = card.costUsd ?? 0;
  for (const [scope, capacity, label] of [
    [card.project, project, 'project'],
    [MACHINE, input.machine, 'machine'],
  ] as const) {
    if (capacity.usdPerDay === undefined) continue;
    const spent = (capacity.spentUsdToday ?? 0) + (usage.usd.get(scope) ?? 0);
    if (spent + cost > capacity.usdPerDay) {
      return `${label} daily budget would be passed ($${spent + cost} of $${capacity.usdPerDay})`;
    }
  }
  return null;
}

/** Whether the only thing missing is a free slot, i.e. pausing a running card would let `card` start. */
const isSlotShortage = (why: string): boolean => why.includes('at capacity');

function take(usage: Usage, card: SchedulerCard, sign: 1 | -1, withCost: boolean): void {
  for (const scope of [card.project, MACHINE]) {
    usage.slots.set(scope, (usage.slots.get(scope) ?? 0) + sign);
    if (withCost) usage.usd.set(scope, (usage.usd.get(scope) ?? 0) + (card.costUsd ?? 0));
  }
}

/**
 * The running card an emergency may pause, or `null`. It must not itself be an emergency, must free what is
 * full (the same project when the project is full, any project when only the machine is), and is the
 * lowest-ranked such card, newest first among equals: the least important, least invested work yields first.
 */
function victimFor(
  card: SchedulerCard,
  why: string,
  input: ScheduleInput,
  index: CardIndex,
  paused: ReadonlySet<CardId>,
  failed: ReadonlySet<CardId>,
): SchedulerCard | null {
  const projectFull = why.startsWith('project');
  const rank = (c: SchedulerCard): number => PRIORITY_RANK[effectivePriority(c, index)];
  const choices = input.running
    .map(entry => index.get(entry.card))
    .filter((c): c is SchedulerCard => c !== undefined)
    .filter(c => !paused.has(c.id) && !failed.has(c.id) && effectivePriority(c, index) !== 'emergency')
    .filter(c => !projectFull || c.project === card.project)
    .sort(
      (a, b) =>
        rank(a) - rank(b) || (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0) || byId(a.id, b.id),
    );
  return choices[0] ?? null;
}

/** Decide the next assignments. `now` is passed in; nothing here reads a clock. */
export function plan(input: ScheduleInput, now: Instant): Plan {
  const nowMs = epochMs(now);
  const index = indexCards(input.cards);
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

  const usage: Usage = { slots: new Map(), usd: new Map() };
  for (const entry of input.running) take(usage, index.get(entry.card) as SchedulerCard, 1, false);

  const assign: Assignment[] = [];
  const stalled: Stalled[] = [];
  const preempt: Preemption[] = [];
  const paused = new Set<CardId>();
  for (const card of candidates) {
    let why = whyNotFit(card, input, usage);
    if (why !== null && isSlotShortage(why) && priorityOf(card) === 'emergency') {
      const victim = victimFor(card, why, input, index, paused, failedIds);
      if (victim !== null) {
        take(usage, victim, -1, false);
        why = whyNotFit(card, input, usage);
        if (why === null) {
          paused.add(victim.id);
          preempt.push({ pause: victim.id, for: card.id });
        } else {
          take(usage, victim, 1, false); // pausing did not help: leave the victim running
        }
      }
    }
    if (why === null) {
      take(usage, card, 1, true);
      assign.push({ card: card.id, to: card.leaf ? 'helper' : 'lead' });
    } else {
      stalled.push({ card: card.id, why });
    }
  }

  const failed = [...failedIds].sort(byId).map((card): Failed => ({ card, why: 'deadline passed' }));
  return { assign, stalled, failed, preempt };
}
