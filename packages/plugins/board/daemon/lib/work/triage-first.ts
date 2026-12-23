/**
 * HIS OWN ASK IS TRIAGED BEFORE A HELPER STARTS ON IT (docs/board.md "A task nobody triaged"). The quick path writes a "tiny, low
 * risk, clear" triage record nobody sized; for a task the OWNER asked for that skipped the one step where the size, the risk and the
 * clarity are said out loud. So a ferret that hands on, claims or starts under his untriaged ask is refused with the command to run,
 * and the quick mark is earned instead: the Board gives it itself when a triage says the ask is tiny, low risk, clear and carries no
 * owner trigger ({@link tinyAskPromotion}). Everything else of his asks keeps the normal spec and his yes.
 *
 * Whose ask it is is read on the task AND every task above it (`fy new` and a handover make children whose own `askedBy` is the
 * agent's, and his ask can be put under an agent's task: reading one task alone would let either go round the rule). Pure and
 * total: no store, no clock.
 */
import {
  formatTaskRef,
  type Task,
  type TaskActor,
  type TaskId,
  type WorkLaneId,
  workLaneOfTask,
} from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import type { BoardIndex } from '../board/graph.ts';
import { taskAskedBy } from '../board/origin.ts';
import type { Waiting } from './dependencies.ts';
import { isUntriaged, type QuickChange } from './quick-path.ts';
import { stagedWork, type TriagedWork } from './stage-rules.ts';

/**
 * THE ONE SWITCH of the tiny path. `true`: a triage of his own ask that says tiny, low risk, clear and no owner trigger goes straight
 * to work (the Board marks it `quick`). `false`: his ask never takes it, so every one of his asks gets a spec and his yes first
 * (his Dec 16 rule "their spec or intent, before they go on"). The triage-first refusal does not depend on it.
 */
const TINY_ASK_PATH = true;

/** How many OTHER live tasks may hang under his quick ask before it has grown: the second one is refused ("this has grown"). */
const MAX_QUICK_CHILDREN = 1;

/** Why a quick ask of his went back to triage, as its history says it. */
const GROWN_REASON = 'this has grown: triaged again, it no longer says tiny, low risk and clear';

/** How many parents the climb to the top task follows: a deeper chain is read as the task it reached. */
const MAX_CLIMB = 64;

/** Why the Board moved his triaged ask to work with no spec step, as its history says it. */
const TINY_ASK_REASON = 'his ask, triaged tiny, low risk and clear: no spec step';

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
const isHisAsk = (top: Pick<Task, 'ask' | 'askedBy'>): boolean => (top.askedBy ?? taskAskedBy(top)) === 'person';

/**
 * Whether a ferret's start on `task` must wait for a triage: the task is untriaged and still open, and the TOP task of its tree is
 * the owner's own ask that nobody triaged either. A task under a TRIAGED top is the plan's own work and is not held up here.
 */
export const triageFirst = (task: Task, top: Task): boolean => isUntriaged(task) && topNeedsTriage(top);

/** The task of `chain` (itself or one above it) that is the owner's own ask nobody triaged, the nearest first. */
const needingTriage = (chain: readonly Task[]): Task | undefined => chain.find(each => topNeedsTriage(each));

/** Whether a task made under `top` would be held for its triage: `top` is open, the owner's own ask, and nobody triaged it. */
export const topNeedsTriage = (top: Pick<Task, 'ask' | 'askedBy' | 'dropped' | 'work'>): boolean =>
  top.dropped === null && top.work.stage === 'triage' && top.work.triage === undefined && isHisAsk(top);

/** The refusal: one sentence, with the command to run (on the top task: that is the one that is his ask). */
export const triageFirstSentence = (top: Pick<Task, 'id'>): string =>
  `${formatTaskRef(top)} is the owner's own ask, so it is triaged before a helper starts on it: run \`fy task triage ${formatTaskRef(top)} --kind <find-out|make|act|watch> --size <tiny|small|medium|large> --risk <low|medium|high>\` (a \`--no <question>\` answer needs \`--discovery <inquiry>\`; a helper asks its lead to run it).`;

/** Whether `top` is the owner's own ask that the Board moved to work on its quick mark (tiny, low risk, clear): the ask that can grow. */
export const isQuickAsk = (top: Task): boolean =>
  top.dropped === null && top.work.triage?.quick === true && isHisAsk(top);

/** A task still counting: not dropped, not done. */
const isLive = (task: Task): boolean => task.dropped === null && task.work.stage !== 'done';

/** Every task under `top` (any depth), read through `childrenOf`. */
const descendantsOf = (top: Task, childrenOf: (id: TaskId) => readonly Task[]): readonly Task[] => {
  const found: Task[] = [];
  for (let next = [...childrenOf(top.id)]; next.length > 0 && found.length < 256; ) {
    const level = next;
    found.push(...level);
    next = level.flatMap(task => childrenOf(task.id));
  }
  return found;
};

/** The sentence of a start refused because his tiny ask has grown: a second task runs under it. */
const grownSentence = (task: Pick<Task, 'id'>, top: Pick<Task, 'id'>): string =>
  `${formatTaskRef(task)} would be another task under ${formatTaskRef(top)}, the owner's own tiny ask, and this has grown: triage it again with \`fy task triage ${formatTaskRef(top)} --kind <find-out|make|act|watch> --size <tiny|small|medium|large> --risk <low|medium|high>\` (a \`--no <question>\` answer needs \`--discovery <inquiry>\`; a helper asks its lead to run it), and a bigger ask takes a spec and his yes.`;

/**
 * Why a start on `task` is held, or `undefined` when it is not: it, or a task above it, is his own ask that nobody triaged
 * ({@link triageFirstSentence}), or it would be a SECOND started task under his quick ask (one that left New), which has grown past
 * tiny ({@link grownSentence}). `chain` is the task and every task above it (top last); `tree` is every task under the top.
 */
export const holdSentence = (task: Task, chain: readonly Task[], tree: readonly Task[]): string | undefined => {
  if (!isUntriaged(task)) return undefined;
  const asked = needingTriage(chain);
  if (asked !== undefined) return triageFirstSentence(asked);
  const top = chain[chain.length - 1] ?? task;
  if (task.id === top.id || !isQuickAsk(top)) return undefined;
  const others = tree.filter(each => each.id !== task.id && isLive(each) && !isUntriaged(each));
  return others.length >= MAX_QUICK_CHILDREN ? grownSentence(task, top) : undefined;
};

/**
 * The admission of a start or claim on `task` (`admitQuickStart`): `true` when it is held (his own untriaged ask, or a second task
 * under his quick ask), so it takes no quick start and stays in New. A ferret is REFUSED with the sentence instead of being let by;
 * the owner's own start goes on.
 */
export const triageFirstHold = (
  task: Task,
  context: { readonly index: BoardIndex; readonly actor: TaskActor },
): boolean => {
  const chain = chainOf(task, id => context.index.get({ id }));
  const top = chain[chain.length - 1] ?? task;
  const sentence = holdSentence(
    task,
    chain,
    isQuickAsk(top) ? descendantsOf(top, id => context.index.children(id)) : [],
  );
  if (sentence === undefined) return false;
  if (context.actor.kind === 'ferret') throw new BoardError('invalid', sentence);
  return true;
};

/**
 * A NEW triage of his quick ask (it stands at work, marked quick, and is the top task): allowed, and read as "has it grown?". The
 * record is judged as if the task stood at triage ({@link retriaged}); if it still says tiny, low risk and clear the ask stays quick at
 * work, otherwise the quick mark goes and the task goes the normal way (spec, his yes).
 */
export const isRetriage = (task: Task): boolean =>
  task.parent === null && task.work.stage === 'work' && isQuickAsk(task);

/** The task as a new triage reads it: back at triage (the stage rules judge the record, nothing is stored from this copy). */
export const retriaged = (task: Task): Task => ({ ...task, work: { ...task.work, stage: 'triage' } });

/** The history event of a quick ask sent back to triage because its new triage no longer says tiny. */
export const grownMove = (lane: WorkLaneId) =>
  ({ type: 'staged', from: 'work', to: 'triage', reason: GROWN_REASON, lane }) as const;

/**
 * The move the Board makes after a triage of his own ask: to work, marked `quick`, when the record says tiny, low risk, clear (the
 * route is the spec) and carries nothing that asks the owner (no risk tag, no emergency, no discovery, no blocking assumption), and
 * the stage rules agree (a task that waits on something does not move). `null` otherwise, and with {@link TINY_ASK_PATH} off:
 * the task then takes the normal spec.
 */
export const tinyAskPromotion = (
  held: Task,
  decided: TriagedWork,
  top: Task,
  now: string,
  waiting: readonly Waiting[],
  /** The switch; a test passes `false` to read the path turned off. */
  enabled: boolean = TINY_ASK_PATH,
): QuickChange | null => {
  const record = decided.work.triage;
  if (!enabled || record === undefined || held.id !== top.id || !isHisAsk(top)) return null;
  if (decided.route !== 'spec') return null;
  if (record.size !== 'tiny' || record.risk.level !== 'low' || record.risk.tags.length > 0) return null;
  if (record.emergency || record.discovery !== null || record.assumptions.some(assumption => assumption.blocking))
    return null;
  const marked: Task = { ...held, work: { ...decided.work, triage: { ...record, quick: true } } };
  const moved = stagedWork(marked, { stage: 'work', reason: TINY_ASK_REASON }, now, waiting);
  if (!moved.ok) return null;
  return { ...moved.value, lane: workLaneOfTask({ work: moved.value.work, assignee: held.assignee }) };
};
