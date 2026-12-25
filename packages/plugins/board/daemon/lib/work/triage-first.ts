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
import { formatTaskRef, type Task, type TaskActor, type TaskId, workLaneOfTask } from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import type { BoardIndex } from '../board/graph.ts';
import type { BoardStore } from '../board/ports.ts';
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
export const isHisAsk = (top: Pick<Task, 'ask' | 'askedBy'>): boolean => (top.askedBy ?? taskAskedBy(top)) === 'person';

/** The task of `chain` (itself or one above it) that is the owner's own ask nobody triaged, the nearest first. */
const needingTriage = (chain: readonly Task[]): Task | undefined => chain.find(each => topNeedsTriage(each));

/** Whether a task made under `top` would be held for its triage: `top` is open, the owner's own ask, and nobody triaged it. */
const topNeedsTriage = (top: Pick<Task, 'ask' | 'askedBy' | 'dropped' | 'work'>): boolean =>
  top.dropped === null && top.work.stage === 'triage' && top.work.triage === undefined && isHisAsk(top);

/** The refusal: one sentence, with the command to run (on the top task: that is the one that is his ask). */
export const triageFirstSentence = (top: Pick<Task, 'id'>, loops = true): string =>
  `${formatTaskRef(top)} is the owner's own ask, so it is triaged before a helper starts on it: run \`fy task triage ${top.id} --kind <find-out|make|act|watch> --size <tiny|small|medium|large> --risk <low|medium|high> --title "<2 to 5 words that name it>"${loops ? ' [--loop <yes|no> --loop-why "<one line>" for a make task]' : ''}\` (a \`--no <question>\` answer needs \`--discovery <inquiry>\`; a helper asks its lead to run it).`;

/** Why a task is still in New, and what the reader does about it. */
export interface NewHold {
  /** `triage`: his ask nobody triaged. `waits`: held by a ferret under his triaged ask, it could not start (it waits on another task). `spec`: triaged, but not at work: it needs its spec and a yes. */
  readonly kind: 'triage' | 'waits' | 'spec';
  /** One sentence for the ferret, its lead or the owner: why, and the command to run when there is one. */
  readonly sentence: string;
}

/**
 * THE ONE ANSWER to "is this task still in New, why, and who does what now". The brief of a start, a start, a claim, a merge notice
 * and a done notice all read it, and nothing else decides. `loops`: whether Loops is on (else no word of it). `chain` is the task and every task above it (top last). It answers for
 * the task's OWN stage `triage` alone: a task in discovery, spec or plans, at work or past it is not in New, whatever is above it.
 */
export const heldInNew = (task: Task, chain: readonly Task[], loops = true): NewHold | undefined => {
  if (task.dropped !== null || task.work.stage !== 'triage') return undefined;
  const asked = needingTriage(chain);
  if (asked !== undefined) return { kind: 'triage', sentence: triageFirstSentence(asked, loops) };
  if (!chain.some(isHisAsk)) return undefined;
  if (isUntriaged(task))
    return task.assignee === null
      ? undefined
      : { kind: 'waits', sentence: waitsSentence(task, 'it was never started') };
  return {
    kind: 'spec',
    sentence: `${formatTaskRef(task)} is triaged but not at work: it needs its spec and a yes before work starts, so a PR or a done does not move it.`,
  };
};

/** What the holder of a task that could not start reads: why it waits, and how it starts later (nothing retries by itself). */
export const waitsSentence = (task: Pick<Task, 'id'>, why: string): string =>
  `${formatTaskRef(task)} stays in New: ${why}. Start it with \`fy new --task ${task.id} …\` once what it waits for is finished.`;

/** Why a start or claim on an UNTRIAGED `task` is held (his ask nobody triaged, above it or itself), else `undefined`. */
export const holdSentence = (task: Task, chain: readonly Task[], loops = true): string | undefined => {
  const held = isUntriaged(task) ? heldInNew(task, chain, loops) : undefined;
  return held?.kind === 'triage' ? held.sentence : undefined;
};

/** {@link heldInNew} for a task read from the store: its chain by parent. */
export const heldInNewIn = async (
  store: Pick<BoardStore, 'many'>,
  task: Task,
  loops = true,
): Promise<NewHold | undefined> => {
  if (task.dropped !== null || task.work.stage !== 'triage') return undefined;
  const chain: Task[] = [task];
  for (let current = task; current.parent !== null && chain.length < MAX_CLIMB; ) {
    const [parent] = await store.many([current.parent.id]);
    if (parent === undefined) break;
    chain.push(parent);
    current = parent;
  }
  return heldInNew(task, chain, loops);
};

/**
 * The admission of a start or claim on `task` (`admitQuickStart`): `true` when it is held (his own untriaged ask, above it or itself),
 * so it takes no quick start and stays in New. A ferret is REFUSED with the sentence instead of being let by; the owner's own start
 * goes on.
 */
export const triageFirstHold = (
  task: Task,
  context: { readonly index: BoardIndex; readonly actor: TaskActor; readonly loops?: boolean },
): boolean => {
  const sentence = holdSentence(
    task,
    chainOf(task, id => context.index.get({ id })),
    context.loops,
  );
  if (sentence === undefined) return false;
  if (context.actor.kind === 'ferret') throw new BoardError('invalid', sentence);
  return true;
};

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
