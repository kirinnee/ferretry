/**
 * HIS OWN ASK IS TRIAGED BEFORE A HELPER STARTS ON IT (docs/board.md "A task nobody triaged"). The quick path writes a "tiny, low
 * risk, clear" triage record nobody sized; for a task the OWNER asked for that skipped the one step where the size, the risk and the
 * clarity are said out loud. So a ferret that hands on, claims or starts under his untriaged ask is refused with the command to run,
 * and the quick mark is earned instead: the Board gives it itself when a triage says the ask is tiny, low risk, clear and carries no
 * owner trigger ({@link tinyAskPromotion}). Everything else of his asks keeps the normal spec and his yes.
 *
 * Whose ask it is is read on the TOP task of the tree (`fy new` and a handover make children, and a child's own `askedBy` is the
 * agent's: reading it there would let any helper's task go round the rule). Pure and total: no store, no clock.
 */
import { formatTaskRef, type Task, type TaskActor, type TaskId, workLaneOfTask } from '../../../contract/index.ts';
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

/** How many parents the climb to the top task follows: a deeper chain is read as the task it reached. */
const MAX_CLIMB = 64;

/** Why the Board moved his triaged ask to work with no spec step, as its history says it. */
const TINY_ASK_REASON = 'his ask, triaged tiny, low risk and clear: no spec step';

/** The top task of the tree `task` hangs under: itself when it has no parent (or the parent cannot be read). */
export const topTaskOf = (task: Task, find: (id: TaskId) => Task | undefined): Task => {
  let current = task;
  for (let steps = 0; current.parent !== null && steps < MAX_CLIMB; steps += 1) {
    const parent = find(current.parent.id);
    if (parent === undefined) break;
    current = parent;
  }
  return current;
};

/** Whether the owner asked for this task: the stored `askedBy`, else what its ask's source says (as the board reads it everywhere). */
const isHisAsk = (top: Pick<Task, 'ask' | 'askedBy'>): boolean => (top.askedBy ?? taskAskedBy(top)) === 'person';

/**
 * Whether a ferret's start on `task` must wait for a triage: the task is untriaged and still open, and the TOP task of its tree is
 * the owner's own ask that nobody triaged either. A task under a TRIAGED top is the plan's own work and is not held up here.
 */
export const triageFirst = (task: Task, top: Task): boolean => isUntriaged(task) && topNeedsTriage(top);

/** Whether a task made under `top` would be held for its triage: `top` is open, the owner's own ask, and nobody triaged it. */
export const topNeedsTriage = (top: Task): boolean =>
  top.dropped === null && top.work.triage === undefined && isHisAsk(top);

/** The refusal: one sentence, with the command to run (on the top task: that is the one that is his ask). */
export const triageFirstSentence = (top: Pick<Task, 'id'>): string =>
  `${formatTaskRef(top)} is the owner's own ask, so it is triaged before a helper starts on it: run \`fy task triage ${formatTaskRef(top)} --kind <find-out|make|act|watch> --size <tiny|small|medium|large> --risk <low|medium|high>\` (a \`--no <question>\` answer needs \`--discovery <inquiry>\`).`;

/**
 * The admission of a start or claim on `task` (`admitQuickStart`): `true` when it is his own untriaged ask, which takes no quick start
 * (the task stays in New). A ferret is REFUSED with {@link triageFirstSentence} instead of being let by; the owner's own start goes on.
 */
export const triageFirstHold = (
  task: Task,
  context: { readonly index: BoardIndex; readonly actor: TaskActor },
): boolean => {
  const top = topTaskOf(task, id => context.index.get({ id }));
  if (!triageFirst(task, top)) return false;
  if (context.actor.kind === 'ferret') throw new BoardError('invalid', triageFirstSentence(top));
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
): QuickChange | null => {
  const record = decided.work.triage;
  if (!TINY_ASK_PATH || record === undefined || held.id !== top.id || !isHisAsk(top)) return null;
  if (decided.route !== 'spec') return null;
  if (record.size !== 'tiny' || record.risk.level !== 'low' || record.risk.tags.length > 0) return null;
  if (record.emergency || record.discovery !== null || record.assumptions.some(assumption => assumption.blocking))
    return null;
  const marked: Task = { ...held, work: { ...decided.work, triage: { ...record, quick: true } } };
  const moved = stagedWork(marked, { stage: 'work', reason: TINY_ASK_REASON }, now, waiting);
  if (!moved.ok) return null;
  return { ...moved.value, lane: workLaneOfTask({ work: moved.value.work, assignee: held.assignee }) };
};
