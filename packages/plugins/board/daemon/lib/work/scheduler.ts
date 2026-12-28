/**
 * The scheduler: given the cards, the capacity and what is running, say who gets which card now
 * (work-model.md "Board and scheduling"). Pure: the same input and `now` give the same plan, in the same order.
 *
 * Rules, each with its reason:
 * - NEVER assign a card with an open block. A block is the owner's or another card's say-so that work cannot
 *   start; breaking it wastes a ferret.
 * - NEXT = an EMERGENCY first, then the card that frees the most cards behind it (all of them, not only the next), then
 *   the highest effective priority, then the oldest. The order is a total order (ties end on the id), so two runs cannot disagree.
 * - LEAF cards go to helpers, parents stay with the lead. A ferret never picks its own card; the plan does.
 * - CAPACITY counts FERRETS from the LIVE ROSTER: a running entry names the live ferret that holds the card, and a ferret
 *   holds ONE slot in a scope however many cards it is assigned (and until it stops, whatever became of the cards). It
 *   is counted per TREE (the card's topic, else the top of its tree), per project and for the machine, plus an optional USD
 *   per day. usage(tree) = max(L, H + W): L is the number of leads in the tree that run (working or waiting; two
 *   different ferrets are two leads, one ferret holding several parents is one), H the FERRETS the tree's helpers run (a helper task in a round counts its builder or fixer and its reviewers: `RunningEntry.ferrets`, at least 1), W is the number of those leads that are WORKING. A lead of a project the caller left alone (`notPreemptible`) is always WORKING: it lends nothing. A lead is WAITING only when every
 *   parent it holds has a descendant IN FLIGHT (a running helper, or ready or stalled with no open block); a
 *   failed, parked, new, spec, blocked, built or proving child is held by nobody, so it is not waited on. A waiting
 *   lead lends its one slot to the FIRST helper of its own tree, never across trees (otherwise a tree would starve
 *   its own helpers: under cap 1 the lead would hold the only slot and its leaf could never run). Starting a new
 *   lead (its tree has none running) always needs one free slot; a helper needs one only if it raises its tree's
 *   usage. Totals are the sum over trees. A project with no capacity entry has none: its cards stall, never run.
 * - RUNS RESERVE (one rule, keyed by RUN): the places an ACTIVE make run has not launched yet (`ScheduleInput.rounds`: its start weight
 *   less its ferrets that are live) are taken in the project and on the machine until the run ends, whoever holds the task and
 *   whether it has children. A lead that holds a run's task is working: it lends no slot. Nothing else adds or frees a place.
 * - A card with `waits` (nothing can start it yet) is stalled with that reason and takes NO place; the cards behind it are judged on
 *   their own.
 * - SPEND is optional. A scope (a project, the machine) with no `usdPerDay` has no limit and never stalls a card for
 *   money. Over a set limit the card STALLS with "spend limit: $X of $Y today"; when both scopes are over, the TIGHTER
 *   limit (the lower `usdPerDay`) is the one named.
 * - OVER CAPACITY is STALLED, not failed: waiting is not a fault. Only a passed DEADLINE fails a card, while it
 *   is ready, stalled or running, and a deadline overrides every wait: a card past it fails whatever it waits on (a block,
 *   a dependency, a slot). Which cards fail reads the cards alone: no roster, capacity, block or spend is an input to it.
 * - A failed running card still holds its slot in this plan: it is a ferret that has not stopped yet. The next
 *   plan, after the caller stops it, reuses the slot.
 * - An EMERGENCY with no free slot may PAUSE one running card of lower priority, never kill it, and only when a
 *   pause is what is missing (not when the day's budget is spent). Each card is paused at most once per plan. A card
 *   the input names `notPreemptible` (a task of a project the caller left alone this pass) still holds its slot and
 *   is counted, but is never chosen as the victim.
 */
import { epochMs, type Instant } from '@ferretry/std';
import type { StalledCode } from '../../../contract/work-plan.ts';
import { openBlocks } from './blocks.ts';
import { noPriceWords, uncertainWords } from './day-limit.ts';
import { isFinished } from './finished.ts';
import { transitiveDependents, waitedOnBy } from './graph.ts';
import { effectivePriority, indexCards, PRIORITY_RANK, type CardIndex } from './priority.ts';
import type { Capacity, CardId, EffectivePriority, ScheduleInput, SchedulerCard } from './types.ts';

export interface Assignment {
  readonly card: CardId;
  readonly to: 'helper' | 'lead';
  /** How many unfinished cards wait behind this one (absent: none), directly or through others: why it stands where it stands. */
  readonly frees?: number;
  /** The unit's idle agent that takes this step: no new ferret (W1). Absent: a new helper starts. */
  readonly carrier?: string;
}
/** Why a card waits, as a code a caller can switch on (the sentence in `why` is for people, never matched). */
export interface Stalled {
  readonly card: CardId;
  readonly code: StalledCode;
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

/** The card as a plain start: its carrier set aside (the agent was taken, or none was offered). */
const withoutCarrier = (card: SchedulerCard): SchedulerCard =>
  Object.fromEntries(Object.entries(card).filter(([key]) => key !== 'carrier')) as SchedulerCard;

const byId = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** One card a ferret holds: a running one from the input, or one this plan has just assigned. */
interface Held {
  readonly card: SchedulerCard;
  /** The live ferret that holds it; absent for a card this plan assigns and for an input that names none (each its own ferret). */
  readonly ferret?: string;
  readonly as: 'helper' | 'lead';
  /** The ferrets this card holds: a helper's `RunningEntry.ferrets`; 1 for a lead and for a card this plan assigns. */
  readonly ferrets: number;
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

/**
 * The tree a card belongs to, as the key capacity counts: the card's own `topic`, else the nearest ancestor's,
 * else the top of its tree. The prefixes keep a topic name and a card id from ever being the same key.
 */
function treeKeyOf(card: SchedulerCard, tree: Tree): string {
  const above = ancestorsOf(card, tree);
  const named = [card, ...above].find(c => c.topic !== undefined);
  return named?.topic !== undefined ? `topic:${named.topic}` : `top:${(above.at(-1) ?? card).id}`;
}

/** What `usageIn` reads besides the ferrets: the tree, the cards a plan has already failed, and the cards that never lend. */
interface UsageContext {
  readonly tree: Tree;
  readonly failed: ReadonlySet<CardId>;
  /** The input's `notPreemptible`: cards of a project the caller left alone. A lead among them holds its slot and lends none of it. */
  readonly keep: ReadonlySet<CardId>;
  /** The input's `rounds`: the pending ferrets of each ACTIVE make run, by the run's task. */
  readonly rounds: ReadonlyMap<CardId, number>;
}

/**
 * Whether a lead is WAITING, so that its slot is lent to the helpers of its own tree: something below it is in flight, and it is
 * not one the caller left alone. A project left alone means nothing NEW starts there and that its slots are not free: its leads
 * count as working, so a helper of another project (an emergency under a parent reparented across projects) cannot ride on the
 * slot a lead of an unreadable project holds.
 */
function isWaitingLead(entry: Held, helpers: ReadonlySet<CardId>, at: UsageContext): boolean {
  return !at.keep.has(entry.card.id) && !at.rounds.has(entry.card.id) && hasInFlightBelow(entry.card, helpers, at);
}

/**
 * Whether a card below `card` is IN FLIGHT: a ferret is working it (a running helper), or it would start the
 * moment a slot freed (ready or stalled, no open block, deadline not passed). A failed, parked, new, spec,
 * blocked, built or proving child is held by nobody, so a lead cannot be waiting on it.
 */
function hasInFlightBelow(card: SchedulerCard, helpers: ReadonlySet<CardId>, at: UsageContext): boolean {
  const seen = new Set<CardId>([card.id]);
  const todo = [...(at.tree.children.get(card.id) ?? [])];
  for (let id = todo.pop(); id !== undefined; id = todo.pop()) {
    if (seen.has(id)) continue;
    seen.add(id);
    const below = at.tree.index.get(id);
    if (below === undefined) continue;
    if (helpers.has(id)) return true;
    if (isWaitingForSlot(below) && below.waits === undefined && openBlocks(below).length === 0 && !at.failed.has(id))
      return true;
    todo.push(...(at.tree.children.get(id) ?? []));
  }
  return false;
}

/** The slots held in one scope: the total, and the trees whose lead runs there. */
interface Usage {
  readonly total: number;
  readonly leadTrees: ReadonlySet<string>;
}

/**
 * The ONE entry that stands for each named ferret in a scope: a ferret holds ONE slot however many cards it is assigned.
 * Its helper card wins (the one with the most ferrets in its round, the lowest id on a tie), because that carries the round's
 * weight; failing that, a lead card that is WORKING (nothing below it in flight) wins over a waiting one, because a lead
 * holding any parent that is not waiting is working. Anonymous entries stand for themselves.
 */
function oneEntryPerFerret(entries: readonly Held[], helpers: ReadonlySet<CardId>, at: UsageContext): Held[] {
  const named = new Map<string, Held[]>();
  const anonymous: Held[] = [];
  for (const entry of entries) {
    if (entry.ferret === undefined) anonymous.push(entry);
    else named.set(entry.ferret, [...(named.get(entry.ferret) ?? []), entry]);
  }
  const chosen = [...named.values()].map(group => {
    const ordered = [...group].sort((a, b) => byId(a.card.id, b.card.id));
    const helper = ordered.filter(entry => entry.as === 'helper').sort((a, b) => b.ferrets - a.ferrets)[0];
    if (helper !== undefined) return helper;
    return ordered.find(entry => !isWaitingLead(entry, helpers, at)) ?? (ordered[0] as Held);
  });
  return [...chosen, ...anonymous];
}

/**
 * Slots in use in `scope` (one project, or the whole machine when `null`), minus the paused. FERRETS are counted (D6): each
 * named ferret once in the scope (`oneEntryPerFerret`). A slot belongs to a TREE (see `treeKeyOf`), and
 * usage(tree) = max(L, H + W): L the leads in it, H the helpers' ferrets running in it, W the leads that are WORKING. A lead is
 * WAITING only when every parent it holds has a descendant in flight (and its project was not left alone: that lead lends
 * nothing); a waiting lead lends its slot to the helpers of its own tree, never to another tree. Two leads with different ferrets are two leads. Leads that name no ferret (a hand-built input,
 * a card this plan assigns) are ONE lead per tree, and join a named one rather than add to it. Project and machine totals are
 * the sum over trees.
 */
function usageIn(scope: string | null, held: readonly Held[], paused: ReadonlySet<CardId>, at: UsageContext): Usage {
  const live = held.filter(entry => !paused.has(entry.card.id));
  const helpers = new Set(live.filter(entry => entry.as === 'helper').map(entry => entry.card.id));
  const here = live.filter(entry => scope === null || entry.card.project === scope);
  const trees = new Map<string, { named: Held[]; anonymous: Held[]; helpers: number }>();
  for (const entry of oneEntryPerFerret(here, helpers, at)) {
    const key = treeKeyOf(entry.card, at.tree);
    const found = trees.get(key) ?? { named: [], anonymous: [], helpers: 0 };
    if (entry.as === 'helper') found.helpers += entry.ferrets;
    else if (entry.ferret === undefined) found.anonymous.push(entry);
    else found.named.push(entry);
    trees.set(key, found);
  }
  let total = 0;
  const leadTrees = new Set<string>();
  for (const [key, found] of trees) {
    const waiting = (entry: Held): boolean => isWaitingLead(entry, helpers, at);
    const leads = found.named.map(entry => ({ working: !waiting(entry) }));
    if (found.anonymous.length > 0) {
      const anonymousWorking = !found.anonymous.every(waiting);
      if (leads.length === 0) leads.push({ working: anonymousWorking });
      else if (anonymousWorking) {
        const idle = leads.find(lead => !lead.working);
        if (idle !== undefined) idle.working = true;
      }
    }
    if (leads.length > 0) leadTrees.add(key);
    total += Math.max(leads.length, found.helpers + leads.filter(lead => lead.working).length);
  }
  // The places the ACTIVE runs of this scope have not launched yet: keyed by run, never by holder or tree shape.
  for (const [id, pending] of at.rounds) {
    const run = at.tree.index.get(id);
    if (run !== undefined && (scope === null || run.project === scope)) total += pending;
  }
  return { total, leadTrees };
}

/** A card that would start if only a slot were free: the states a plan may assign. */
const isWaitingForSlot = (card: SchedulerCard): boolean => card.state === 'ready' || card.state === 'stalled';

/**
 * Whether a deadline has passed at `now`: strictly after it. The ONE reading of the clock against a deadline, shared by the
 * plan (who is late) and by the write that fails a task (the task's CURRENT deadline, judged again at write time).
 */
export function isPastDeadline(deadline: Instant | null, now: Instant): boolean {
  return deadline !== null && epochMs(now) > epochMs(deadline);
}

/** Money already reserved by cards assigned in this plan, per project and (under `null`) for the machine. */
type Reserved = ReadonlyMap<string | null, number>;

/** What `whyNotFit` reads: the plan's input and the state it has built so far. */
interface Situation extends UsageContext {
  readonly input: ScheduleInput;
  readonly held: readonly Held[];
  readonly paused: ReadonlySet<CardId>;
  readonly reserved: Reserved;
}

/**
 * Why `card` cannot start under `now`, or `null` when it fits. The first reason that applies. A card takes a new
 * slot only when its ferret is not already counted (a lead already running the topic needs none).
 */
function whyNotFit(card: SchedulerCard, as: Held['as'], at: Situation): Unfit | null {
  const { input } = at;
  const project: Capacity | undefined = Object.hasOwn(input.projects, card.project)
    ? input.projects[card.project]
    : undefined;
  if (project === undefined) return { code: 'no-capacity', why: `no capacity is set for project ${card.project}` };
  const key = treeKeyOf(card, at.tree);
  const held = [...at.held, { card, as, ferrets: 1, ...(card.carrier === undefined ? {} : { ferret: card.carrier }) }];
  // A card needs a slot only if it RAISES its tree's usage; a new lead (its tree has no lead running) always needs
  // one free slot. A scope that may run nothing (max 0) stalls everything.
  for (const [scope, max, label] of [
    [card.project, project.maxRunning, 'project'],
    [null, input.machine.maxRunning, 'machine'],
  ] as const) {
    const before = usageIn(scope, at.held, at.paused, at);
    const after = usageIn(scope, held, at.paused, at);
    const startsLead = as === 'lead' && !before.leadTrees.has(key);
    const needsSlot = startsLead || after.total > before.total;
    const wanted = Math.max(after.total, before.total + (startsLead ? 1 : 0));
    if (max === 0 || (needsSlot && wanted > max))
      return { code: 'capacity', why: `${label} is at capacity (${before.total} of ${max} running)` };
  }
  return overSpend(card, project, input.machine, at.reserved);
}

/** What a card cannot start for: the code a caller switches on and the sentence a person reads. */
interface Unfit {
  readonly code: StalledCode;
  readonly why: string;
}

/** Micros as a sentence: whole money is kept in integers and turned into dollars only to be read. */
const dollars = (micros: number): string => `$${(micros / 1_000_000).toFixed(2)}`;

/**
 * The spend limit `card` would pass, or that nobody can check because a ferret of today has no known price, or `null`. A limit the known part
 * already passes is passed, whatever is not known. A scope with no `usdPerDay` has no limit (never a default number). Of the
 * scopes that would be passed, the tighter (lower) limit is named. The sentence is "spend limit: $X of $Y today", X being
 * what the day would hold once this card's cost is in.
 */
function overSpend(card: SchedulerCard, project: Capacity, machine: Capacity, reserved: Reserved): Unfit | null {
  const cost = card.costMicros ?? 0;
  const passed = [
    { scope: card.project, capacity: project },
    { scope: null, capacity: machine },
  ]
    .flatMap(({ scope, capacity }) => {
      if (capacity.usdPerDayMicros === undefined) return [];
      const would = (capacity.spentMicrosToday ?? 0) + (reserved.get(scope) ?? 0) + cost;
      return would > capacity.usdPerDayMicros
        ? [{ would, limit: capacity.usdPerDayMicros, uncertain: uncertainWords(capacity.uncertainToday ?? 0) }]
        : [];
    })
    .sort((a, b) => a.limit - b.limit);
  const tightest = passed[0];
  if (tightest !== undefined)
    return {
      code: 'spend',
      why: `spend limit: ${dollars(tightest.would)} of ${dollars(tightest.limit)} today${tightest.uncertain === '' ? '' : ` (${tightest.uncertain})`}`,
    };
  const noPrice = Math.max(
    ...[project, machine].map(each => (each.usdPerDayMicros === undefined ? 0 : (each.noPriceToday ?? 0))),
  );
  return noPrice === 0
    ? null
    : { code: 'no-price', why: `${noPriceWords(noPrice)}, so the spend limit cannot be checked today` };
}

/** Whether the only thing missing is a free slot, i.e. pausing a running card would let `card` start. */
const isSlotShortage = (unfit: Unfit): boolean => unfit.code === 'capacity';

/**
 * The running card an emergency may pause, or `null`. It must not itself be an emergency, must not be above the
 * emergency in its own tree (pausing the lead that owns it would stop the very work it is for), and must let the
 * emergency fit: pausing it makes `whyNotFit` return `null` in the project AND on the machine (a trial, so a helper
 * in the emergency's own tree, whose slot the lead lends, counts). The lowest-ranked such card goes first, newest
 * first among equals: the least important, least invested work yields first.
 */
function victimFor(card: SchedulerCard, as: Held['as'], at: Situation): SchedulerCard | null {
  const above = new Set(ancestorsOf(card, at.tree).map(c => c.id));
  const rank = (c: SchedulerCard): number => PRIORITY_RANK[effectivePriority(c, at.tree.index)];
  // Only a card that is really RUNNING may be paused: a failed, dropped or superseded one whose ferret has not stopped yet
  // still holds its slot (it is in `held`) but there is nothing left to pause.
  const running = at.held.filter(
    entry => entry.card.state === 'running' && at.input.running.some(r => r.card === entry.card.id),
  );
  const choices = running
    .filter(
      entry =>
        !at.paused.has(entry.card.id) &&
        !at.failed.has(entry.card.id) &&
        !above.has(entry.card.id) &&
        !at.keep.has(entry.card.id),
    )
    .filter(entry => effectivePriority(entry.card, at.tree.index) !== 'emergency')
    .filter(entry => whyNotFit(card, as, { ...at, paused: new Set([...at.paused, entry.card.id]) }) === null)
    .map(entry => entry.card)
    .sort(
      (a, b) =>
        rank(a) - rank(b) || (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0) || byId(a.id, b.id),
    );
  return choices[0] ?? null;
}

/** Decide the next assignments. `now` is passed in; nothing here reads a clock. */
export function plan(input: ScheduleInput, now: Instant): Plan {
  const tree = treeOf(input.cards);
  const { index } = tree;
  const dependents = waitedOnBy(input.cards);
  const runningIds = new Set(input.running.map(entry => entry.card));

  const failedIds = new Set(
    input.cards
      .filter(card => !isFinished(card) && isPastDeadline(card.deadline, now))
      // A running card fails when it is one a plan started or cut off (`running`, `failed`); a ferret on any other stage (a lead
      // writing a spec) holds a slot but has no deadline this plan judges. A card that waits (ready or stalled) fails too, whatever
      // it waits on: a deadline overrides every wait, so no block, dependency or slot is an input here.
      .filter(
        card =>
          (runningIds.has(card.id) && (card.state === 'running' || card.state === 'failed')) || isWaitingForSlot(card),
      )
      .map(card => card.id),
  );

  const priorityOf = (card: SchedulerCard): EffectivePriority => effectivePriority(card, index);
  const freed = (card: SchedulerCard): number =>
    transitiveDependents(dependents, card.id).filter(id => !isFinished(index.get(id) as SchedulerCard)).length;
  const candidates = input.cards
    .filter(card => isWaitingForSlot(card) && !runningIds.has(card.id))
    .filter(card => openBlocks(card).length === 0 && !failedIds.has(card.id))
    .map(card => ({
      card,
      emergency: priorityOf(card) === 'emergency' ? 1 : 0,
      rank: PRIORITY_RANK[priorityOf(card)],
      freed: freed(card),
    }))
    .sort(
      (a, b) =>
        b.emergency - a.emergency ||
        b.freed - a.freed ||
        b.rank - a.rank ||
        (a.card.createdAt < b.card.createdAt ? -1 : a.card.createdAt > b.card.createdAt ? 1 : 0) ||
        byId(a.card.id, b.card.id),
    )
    .map(entry => entry.card);
  // ONE AGENT PER UNIT builds its steps IN THE UNIT'S ORDER (W2): a unit stands where its best-ranked step stands, and its steps are then
  // tried in build order, so the first one that fits runs and priority only ranks units against each other, never steps inside one.
  const ranked = ((): SchedulerCard[] => {
    const byUnit = new Map<string, SchedulerCard[]>();
    for (const card of candidates)
      if (card.unit !== undefined) byUnit.set(card.unit, [...(byUnit.get(card.unit) ?? []), card]);
    const placed = new Set<string>();
    return candidates.flatMap(card => {
      if (card.unit === undefined) return [card];
      if (placed.has(card.unit)) return [];
      placed.add(card.unit);
      return (byUnit.get(card.unit) ?? []).sort((a, b) => (a.unitOrder ?? 0) - (b.unitOrder ?? 0) || byId(a.id, b.id));
    });
  })();

  // A running id with no card is skipped, not trusted: `parseScheduleInput` refuses it, but this function is
  // total over its declared type, so a hand-built input degrades to "that ferret is unknown" and never throws.
  const held: Held[] = input.running.flatMap(entry => {
    const card = index.get(entry.card);
    return card === undefined
      ? []
      : [
          {
            card,
            as: entry.as,
            ferrets: entry.as === 'helper' ? (entry.ferrets ?? 1) : 1,
            ...(entry.ferret === undefined ? {} : { ferret: entry.ferret }),
          },
        ];
  });
  const reserved = new Map<string | null, number>();
  const keep = new Set(input.notPreemptible ?? []);
  const rounds = new Map((input.rounds ?? []).map(run => [run.card, run.pending] as const));
  // One agent per unit (W1): a unit with a ferret working a step admits none, and otherwise only the first step the plan admits; an idle agent takes one step per plan.
  const unitsTaken = new Set(input.activeUnits ?? []);
  const carriersTaken = new Set<string>();

  const assign: Assignment[] = [];
  const stalled: Stalled[] = [];
  const preempt: Preemption[] = [];
  const paused = new Set<CardId>();
  for (const card of ranked) {
    const as: Held['as'] = card.leaf ? 'helper' : 'lead';
    const at = (): Situation => ({ input, tree, held, paused, reserved, failed: failedIds, keep, rounds });
    if (card.waits !== undefined) {
      stalled.push({ card: card.id, code: card.waitsCode ?? 'lead', why: card.waits });
      continue;
    }
    if (card.unit !== undefined && unitsTaken.has(card.unit)) {
      stalled.push({
        card: card.id,
        code: 'unit',
        why: `its unit (${card.unit}) has one agent, and it is on another step: this one is built after it`,
      });
      continue;
    }
    // An agent takes ONE step per plan: a second step it was offered starts a NEW helper instead, judged like any start.
    const carrier = card.carrier !== undefined && !carriersTaken.has(card.carrier) ? card.carrier : undefined;
    const fitting = carrier === undefined ? withoutCarrier(card) : { ...card, costMicros: 0 };
    let unfit = whyNotFit(fitting, as, at());
    if (unfit !== null && input.preemption !== false && isSlotShortage(unfit) && priorityOf(card) === 'emergency') {
      const victim = victimFor(card, as, at());
      if (victim !== null) {
        // `victimFor` chose it by trial: with it paused, `whyNotFit` already returned null on this very state, so
        // there is no "pausing did not help" case to undo.
        paused.add(victim.id);
        preempt.push({ pause: victim.id, for: card.id });
        unfit = null;
      }
    }
    if (unfit === null) {
      held.push({ card, as, ferrets: 1, ...(carrier === undefined ? {} : { ferret: carrier }) });
      if (card.unit !== undefined) unitsTaken.add(card.unit);
      if (carrier !== undefined) carriersTaken.add(carrier);
      for (const scope of [card.project, null])
        reserved.set(scope, (reserved.get(scope) ?? 0) + (fitting.costMicros ?? 0));
      assign.push({
        card: card.id,
        to: as,
        ...(freed(card) === 0 ? {} : { frees: freed(card) }),
        ...(carrier === undefined ? {} : { carrier }),
      });
    } else {
      stalled.push({ card: card.id, code: unfit.code, why: unfit.why });
    }
  }

  const failed = [...failedIds].sort(byId).map((card): Failed => ({ card, why: 'deadline passed' }));
  return { assign, stalled, failed, preempt };
}
