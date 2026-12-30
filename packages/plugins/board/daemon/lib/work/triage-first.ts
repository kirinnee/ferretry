/**
 * NO WORK WITHOUT TRIAGE (docs/board.md "Everything goes through triage"; the owner, 27 Dec 2026). A task nobody triaged is not begun: a
 * move to work, a claim and a hand-over are refused with one sentence that holds the command. Nothing else is: a ferret starts, a task is
 * made, a pull request is recorded, a turn ends.
 *
 * ONE exception, the PART ({@link partOf}): a sub-task a ferret made under a task that IS triaged was triaged there, by its lead. It goes to
 * work with a record that says so, because a helper never triages. The owner's own ask is never a part: whose ask it is is read on the task
 * AND every task above it, so his untriaged wish holds everything under it.
 *
 * A triage that says tiny, low risk and clear sends the task to work at once ({@link tinyPromotion}), and a Discovery goes to work whatever
 * its size ({@link discoveryPromotion}): it changes nothing. One that needs a plan stands at its spec from then on ({@link planPromotion}). Pure and total: no store, no clock.
 */
import {
  clarityBucket,
  formatTaskRef,
  isPlanOwed,
  isTerminalStage,
  type Task,
  type TaskActor,
  type TaskId,
  type TriageRecord,
  workLaneOfTask,
} from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import type { BoardIndex } from '../board/graph.ts';
import type { BoardStore } from '../board/ports.ts';
import { taskAskedBy } from '../board/origin.ts';
import type { Waiting } from './dependencies.ts';
import { isUntriaged, type QuickChange } from './quick-path.ts';
import type { Holds } from './holds.ts';
import { stagedWork, type TriagedWork } from './stage-rules.ts';
import { rank, standsAt } from './step-back.ts';

/** How many parents the climb to the top task follows: a deeper chain is read as the task it reached. */
const MAX_CLIMB = 64;

/** Why the Board moved a triaged task to work with no spec step, as its history says it. */
const TINY_REASON = 'triaged tiny, low risk and clear: no spec step';
const DISCOVERY_REASON = 'a Discovery changes nothing: it needs no plan and no yes';
const PLAN_REASON = 'triaged: its plan comes next';

/** `task` and every task above it, the top task last (a parent that cannot be read ends the chain). */
export const chainOf = (task: Task, find: (id: TaskId) => Task | undefined): readonly Task[] => {
  const chain = [task];
  for (let current = task; current.parent !== null && chain.length < MAX_CLIMB; ) {
    const parent = find(current.parent.id);
    if (parent === undefined) break;
    chain.push(parent);
    current = parent;
  }
  return chain;
};

/** Whether the owner asked for this task: the stored `askedBy`, else what its ask's source says (as the board reads it everywhere). */
export const isHisAsk = (top: Pick<Task, 'ask' | 'askedBy'>): boolean => (top.askedBy ?? taskAskedBy(top)) === 'person';

/** Whether the owner's own ask `top` was never triaged: it is open, and it holds every task under it too. */
const hisUntriaged = (top: Pick<Task, 'ask' | 'askedBy' | 'dropped' | 'work'>): boolean =>
  top.dropped === null && top.work.stage === 'triage' && top.work.triage === undefined && isHisAsk(top);

/** Whether somebody triaged `task`, or it was at work before a triage was asked of everything. */
export const isTriaged = (task: Task): boolean =>
  task.dropped === null && (task.work.triage !== undefined || rank(standsAt(task)) >= rank('work'));

/** Whether a task ran its course (it is done, or failed after it had begun): it asks nothing any more, so it holds nothing under it, and nothing new is a part of it. */
const isOver = (task: Task): boolean =>
  task.dropped === null &&
  (task.work.stage === 'done' || (task.work.stage === 'failed' && rank(standsAt(task)) >= rank('work')));

/** Whether somebody said no to a task, or another one took its place: what stands under it does not begin. */
const isGone = (task: Task): boolean => task.dropped !== null || isTerminalStage(task.work.stage);

/** The triaged task an untriaged sub-task is a part of, and what the part may do. */
export interface PartOf {
  readonly of: TaskId;
  /** That task is not at work (it waits for its yes, or is a Discovery): its parts read and change nothing until it is. */
  readonly reads: boolean;
}

/** A task that came out of a Discovery and that nobody has judged yet: nothing under it is a part of what stands further up. */
const isUnjudgedNext = (task: Task): boolean => isUntriaged(task) && task.work.origin?.kind === 'discovery';

/** Whether a triaged task is at work on a change, so that what stands under it may change things too. */
const changesNow = ({ work }: Task): boolean =>
  work.kind !== 'find-out' && (['work', 'built', 'proven'] as const).some(at => at === work.stage);

/**
 * The task above that keeps a TRIAGED sub-task from going to work without a yes of its own; `undefined`: nothing above it waits for one. Under a task that waits for its yes, that nobody
 * triaged, or that is a Discovery, it stays in Triage: else a big wish would be built in tiny steps before anybody said yes to it. One that ran its
 * course is passed by; one that was dropped or replaced holds, or the pieces of what the owner said no to would be built.
 */
export const heldAbove = (above: readonly Task[]): Task | undefined => {
  const his = above.find(hisUntriaged);
  if (his !== undefined) return his;
  const lead = above.find(each => !isOver(each));
  return lead === undefined || (isTriaged(lead) && changesNow(lead)) ? undefined : lead;
};

/** What the ferret of a tiny task reads while `above` holds it, with the way on. */
export const heldAboveSentence = (task: Pick<Task, 'id'>, above: Task): string => {
  const [ref, over] = [formatTaskRef(task), formatTaskRef(above)];
  return isGone(above)
    ? `${over} was ${above.dropped === null ? 'replaced' : 'dropped'}, so what is under it does not begin. Drop ${ref} too: \`fy task drop ${task.id} --reason "<why>"\`. Or, if it is wanted for itself, put it under another task: \`fy task reparent ${task.id} --parent <id>\``
    : `${ref} is tiny and waits in Triage: ${over} is not at work yet, and nothing under it changes anything before that. After that: \`fy task stage ${task.id} work\``;
};

/**
 * The triaged task an untriaged sub-task is a PART of: the nearest one above it. `undefined`: it is nobody's part (it has no triaged task above it, it is
 * the owner's own ask, or his untriaged ask stands above it), so it is triaged itself. So is every task that came out of a Discovery, wherever it stands:
 * nobody has judged it yet. `chain` is the task and every task above it.
 */
export const partOf = (chain: readonly Task[]): PartOf | undefined => {
  const [task, ...above] = chain;
  if (task === undefined || !isUntriaged(task) || chain.some(hisUntriaged) || isHisAsk(task)) return undefined;
  if (task.work.origin?.kind === 'discovery') return undefined;
  const lead = above.find(each => !isOver(each) && (isGone(each) || isTriaged(each) || isUnjudgedNext(each)));
  if (lead === undefined || isGone(lead) || isUnjudgedNext(lead)) return undefined;
  return { of: lead.id, reads: !changesNow(lead) };
};

/** The task of `chain` that has to be triaged before work on the first of it: his untriaged ask, the nearest first, else the task itself. */
const needingTriage = (chain: readonly Task[]): Task | undefined => {
  const his = chain.find(hisUntriaged);
  if (his !== undefined) return his;
  const [task] = chain;
  if (task === undefined || !isUntriaged(task) || partOf(chain) !== undefined) return undefined;
  const open = chain.filter(each => !isOver(each));
  return open.slice(0, open.findIndex(isTriaged) + 1 || undefined).find(isUnjudgedNext) ?? task;
};

/** The refusal: one sentence, with the command to run. */
export const triageFirstSentence = (top: Pick<Task, 'id'>): string =>
  `${formatTaskRef(top)} is not triaged yet, and work starts with triage: run \`fy task triage ${top.id} --kind <discovery|make|act|watch> --size <tiny|small|medium|large> --risk <low|medium|high> --title "<2 to 5 words that name it>"\`, then go on.`;

/** What a helper reads instead: a triage is its lead's to write. */
const askLeadSentence = (top: Pick<Task, 'id'>): string =>
  `${formatTaskRef(top)} is not triaged yet: ask your lead to triage it. Your own work goes on.`;

/** Why a task is still in Triage, and what the reader does about it. */
export interface NewHold {
  /** `triage`: nobody triaged it, or the owner's ask above it. `waits`: a part a ferret holds that could not start (it waits on another task). `spec`: triaged, but not at work: it needs its spec and a yes. */
  readonly kind: 'triage' | 'waits' | 'spec';
  /** One sentence for the ferret, its lead or the owner: why, and the command to run when there is one. */
  readonly sentence: string;
  /** The task that has to be triaged (`triage`), and whether it is the owner's own ask. */
  readonly task?: TaskId;
  readonly his?: boolean;
}

/** Nothing was begun on it: it stands at Triage, or at its spec with no plan written. */
const isBeforeItsPlan = (task: Pick<Task, 'work'>): boolean => task.work.stage === 'triage' || isPlanOwed(task);

/**
 * THE ONE ANSWER to "is this task still in Triage, why, and who does what now". The brief of a start, a start, a claim, a merge notice
 * and a done notice all read it, and nothing else decides. `chain` is the task and every task above it (top last). It answers for
 * the task's OWN stage alone, `triage` or a spec nobody has written yet: a task in discovery, with a plan, at work or past it is not held, whatever is above it.
 */
export const heldInNew = (task: Task, chain: readonly Task[]): NewHold | undefined => {
  if (task.dropped !== null || !isBeforeItsPlan(task)) return undefined;
  const asked = task.work.stage === 'triage' ? needingTriage(chain) : undefined;
  if (asked !== undefined)
    return { kind: 'triage', sentence: triageFirstSentence(asked), task: asked.id, his: isHisAsk(asked) };
  if (isUntriaged(task))
    return task.assignee === null
      ? undefined
      : { kind: 'waits', sentence: waitsSentence(task, 'it was never started') };
  if (!chain.some(isHisAsk)) return undefined;
  return {
    kind: 'spec',
    sentence: `${formatTaskRef(task)} is triaged but not at work: it needs its spec and a yes before work starts.`,
  };
};

/** What the holder of a task that could not start reads: why it waits, and how it starts later (nothing retries by itself). */
export const waitsSentence = (task: Pick<Task, 'id'>, why: string): string =>
  `${formatTaskRef(task)} stays in Triage: ${why}. Start it with \`fy new --task ${task.id} …\` once what it waits for is finished.`;

/** What the lead that triaged or moved a task reads of the `parts` under it that may begin now. */
export const partsSentence = (parts: readonly Pick<Task, 'id'>[]): string =>
  `May begin now, under it: ${parts.map(each => `\`fy task stage ${each.id} work\``).join(', ')}.`;

/** Why a start or claim on an UNTRIAGED `task` is held (nobody triaged it, nor a task it is a part of), else `undefined`. */
export const holdSentence = (task: Task, chain: readonly Task[], helper = false): string | undefined => {
  const held = isUntriaged(task) ? heldInNew(task, chain) : undefined;
  if (held?.kind !== 'triage') return undefined;
  return helper && held.task !== undefined ? askLeadSentence({ id: held.task }) : held.sentence;
};

/** Where a wish stands that somebody put off, or that lay too long. */
const PUT_OFF: readonly string[] = ['parked', 'stalled'];

/**
 * The task as its triage takes it: one that never began and has no record goes back to Triage first, so the command every refusal names works from there
 * too. So does one whose plan nobody has begun to write: until then its triage may still be said better. One that is held for the owner stays where it is.
 */
export const readyForTriage = (task: Task): Task => {
  const { stage, triage, ownerHold, spec } = task.work;
  if (task.dropped === null && ownerHold === undefined && isPlanOwed(task))
    return { ...task, work: { ...task.work, stage: 'triage' } };
  if (task.dropped !== null || triage !== undefined || ownerHold !== undefined || spec !== undefined) return task;
  if (!PUT_OFF.includes(stage) || rank(standsAt(task)) >= rank('work')) return task;
  const { resumeTo: _from, ...work } = task.work;
  return { ...task, work: { ...work, stage: 'triage' } };
};

/** {@link heldInNew} for a task read from the store: its chain by parent. */
export const heldInNewIn = async (store: Pick<BoardStore, 'many'>, task: Task): Promise<NewHold | undefined> => {
  if (task.dropped !== null || !isBeforeItsPlan(task)) return undefined;
  const chain: Task[] = [task];
  for (let current = task; current.parent !== null && chain.length < MAX_CLIMB; ) {
    const [parent] = await store.many([current.parent.id]);
    if (parent === undefined) break;
    chain.push(parent);
    current = parent;
  }
  return heldInNew(task, chain);
};

/**
 * The admission of a start or claim on `task` (`admitQuickStart`): `held` when nobody triaged it, so it stays in Triage; else the triaged task it is a
 * part of, when it is one. A HELPER is refused with the sentence, for a triage is its lead's; a lead is held back by nothing (docs/board.md "Only a lead moves
 * a task"), nor is the owner's own start: the task then stays where it is.
 */
export const triageFirstHold = (
  task: Task,
  context: {
    readonly index: BoardIndex;
    readonly actor: TaskActor;
    /** The ferret that asks has a lead. */
    readonly helper?: boolean;
  },
): { readonly held: boolean; readonly part?: PartOf } => {
  const chain = chainOf(task, id => context.index.get({ id }));
  const sentence = holdSentence(task, chain, context.helper);
  if (sentence === undefined) {
    const part = partOf(chain);
    return { held: false, ...(part === undefined ? {} : { part }) };
  }
  if (context.actor.kind === 'ferret' && context.helper === true) throw new BoardError('invalid', sentence);
  return { held: true };
};

/** The move to work, marked `quick` (no spec step), when the stage rules agree: a task that waits on something does not move. */
const toWork = (
  held: Task,
  decided: TriagedWork,
  reason: string,
  now: string,
  waiting: readonly Waiting[],
): QuickChange | null => {
  const record = decided.work.triage;
  if (record === undefined) return null;
  const marked: Task = { ...held, work: { ...decided.work, triage: { ...record, quick: true } } };
  const moved = stagedWork(marked, { stage: 'work', reason }, now, waiting);
  if (!moved.ok) return null;
  return { ...moved.value, lane: workLaneOfTask({ work: moved.value.work, assignee: held.assignee }) };
};

/** Tiny, low risk and clear, with nothing that asks the owner: it takes no plan. */
const takesNoPlan = (record: TriageRecord): boolean =>
  record.size === 'tiny' &&
  record.risk.level === 'low' &&
  record.risk.tags.length === 0 &&
  !record.emergency &&
  record.discovery === null &&
  !record.assumptions.some(assumption => assumption.blocking) &&
  clarityBucket(record.clarity) === 'clear';

/**
 * The move the Board makes after a triage that says tiny, low risk and clear, with nothing that asks the owner (no risk tag, no emergency, no blocking
 * assumption): to work, whoever asked for it. `null` otherwise: the task then takes the normal spec.
 */
export const tinyPromotion = (
  held: Task,
  decided: TriagedWork,
  now: string,
  waiting: readonly Waiting[],
  /** The tasks above it, the nearest first: {@link heldAbove}. */
  above: readonly Task[],
): QuickChange | null => {
  const record = decided.work.triage;
  if (heldAbove(above) !== undefined || record === undefined || decided.route !== 'spec' || !takesNoPlan(record))
    return null;
  return toWork(held, decided, TINY_REASON, now, waiting);
};

/**
 * A triage that calls for a plan is over: the task stands at its spec, with no command of its ferret's. `null`: its route is another one, something
 * holds it at Triage (an emergency's first step, a scoping), it is a Watch, which makes nothing that a plan describes, or it is so small that it takes no
 * plan and only waits for something else.
 */
export const planPromotion = (
  held: Task,
  decided: TriagedWork,
  now: string,
  waiting: readonly Waiting[],
  holds: Holds,
): QuickChange | null => {
  if (decided.route !== 'spec' || decided.work.kind === 'watch' || decided.work.stage !== 'triage') return null;
  if (decided.work.triage !== undefined && takesNoPlan(decided.work.triage)) return null;
  const moved = stagedWork(
    { ...held, work: decided.work },
    { stage: 'spec', reason: PLAN_REASON },
    now,
    waiting,
    holds,
  );
  if (!moved.ok) return null;
  return { ...moved.value, lane: workLaneOfTask({ work: moved.value.work, assignee: held.assignee }) };
};

/** Whether a task was triaged tiny and clear and only waited in Triage for the task above it: then it needs no plan of its own. */
export const isTinyReady = (task: Task): boolean => {
  const record = task.work.triage;
  return (
    task.dropped === null &&
    task.parent !== null &&
    task.work.stage === 'triage' &&
    task.work.spec === undefined &&
    record !== undefined &&
    record.size === 'tiny' &&
    record.risk.level === 'low' &&
    record.risk.tags.length === 0 &&
    !record.emergency &&
    record.discovery === null &&
    clarityBucket(record.clarity) === 'clear'
  );
};

/** A triaged Discovery goes to work at once, whatever its size: finding out changes nothing, so there is no plan to say yes to. An emergency stops the harm first. */
export const discoveryPromotion = (
  held: Task,
  decided: TriagedWork,
  now: string,
  waiting: readonly Waiting[],
): QuickChange | null =>
  decided.work.kind !== 'find-out' || decided.route === 'mitigate-first'
    ? null
    : toWork(held, decided, DISCOVERY_REASON, now, waiting);
