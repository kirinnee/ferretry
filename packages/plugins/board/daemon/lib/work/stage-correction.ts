/**
 * "THE BOARD IS WRONG": A FERRET SAYS WHERE A TASK REALLY STANDS (docs/board.md "The board is wrong: say so"; the owner, 2026-12-26: "boards
 * should be EASILY changed by ferrets"). Forward and back, to any stage, with a reason. A step left out, a missing template, an open wait
 * is no refusal: the task moves and the line in its story says what is still open.
 *
 * Only who leads the task comes here (`WorkService.requireLeads`), so a yes, a look, a part or a hold that is missing is written down and holds nothing back.
 * WHAT STAYS A NO: a stage the task cannot have, one that was replaced, and one the owner dropped. A yes of theirs is never claimed. The Board's own
 * moves do not come here: they keep the strict table (`stage-rules.ts`).
 *
 * Pure: the service reads what is asked for and writes what comes back.
 */
import {
  boardErr,
  boardOk,
  type BoardErrorCode,
  type BoardResult,
  type CardPhase,
  type CardStage,
  formatTaskRef,
  livePrs,
  MAX_TASK_NOTE_LENGTH,
  moveTo,
  phaseContextOf,
  type Task,
  type TrackedAssumption,
  type WorkBlock,
  type WorkDiscovery,
  type WorkDiscoveryRecord,
  workLaneOfTask,
} from '../../../contract/index.ts';
import { BoardError } from '../board/errors.ts';
import { type TaskContext, withEvent } from '../board/task-actions.ts';
import type { Waiting } from './dependencies.ts';
import { isDeed, yesThatCounts } from './his-yes.ts';
import { type Holds, NO_HOLDS } from './holds.ts';
import { prStillOpen } from './quick-path.ts';
import { isUnreviewed, type ReviewStanding } from './review-gate.ts';
import {
  NOT_BY_STAGE,
  recordedDiscovery,
  specFactsOf,
  type StageChange,
  type WorkRefusal,
  withoutQuick,
} from './stage-rules.ts';
import { isFinished, isPhase, rank, standsAt } from './step-back.ts';

export interface CorrectionRequest {
  readonly stage: CardStage;
  readonly reason?: string | undefined;
  readonly discovery?: WorkDiscoveryRecord | undefined;
}

/** What the service read of the task beyond its own row. */
export interface CorrectionFacts {
  readonly waiting?: readonly Waiting[];
  readonly holds?: Holds;
  /** Its own parts (fanned out, split) that are not done. */
  readonly parts?: readonly Waiting[];
  readonly review?: ReviewStanding | undefined;
  /** The owner's own words let it begin without a plan, and they were found in what he wrote. */
  readonly leave?: boolean;
  /** Whether the caller may take the task out of its drop: the sentence that refuses it, `null` when it may. Absent: the board's own caller, which reads the story (older rule). */
  readonly drop?: string | null | undefined;
}

export interface Correction extends StageChange {
  /** What is still open, for the story and for the answer. Empty: nothing. */
  readonly notes: readonly string[];
  /** What a lead moved it without, as nouns: `a yes to its plan`. Never a yes: the task's block says nothing of one. */
  readonly without: readonly string[];
}

const refuse = (message: string, code: BoardErrorCode = 'invalid'): BoardResult<never, WorkRefusal> =>
  boardErr({ code, message });

/** What a move left behind: `moved without a yes to its plan; still open: …`. */
export const openWords = (notes: readonly string[], without: readonly string[]): string =>
  [
    ...(without.length === 0 ? [] : [`moved without ${without.join(', and without ')}`]),
    ...(notes.length === 0 ? [] : [`still open: ${notes.join('; ')}`]),
  ].join('; ');

/** The same, as the task's story says it. */
export const openNote = (notes: readonly string[], without: readonly string[]): string =>
  openWords(notes, without).slice(0, MAX_TASK_NOTE_LENGTH);

const refs = (waiting: readonly Waiting[]): string => waiting.map(each => formatTaskRef(each.ref)).join(', ');

export const endOfParts = (parts: readonly Waiting[]): string =>
  `the end of its own part${parts.length === 1 ? '' : 's'} ${refs(parts)}`;

/** The stages on the way to `to`, each a move with every check of its own: nothing is built that was never at work, nothing is done that was never built. */
export const roadTo = (task: Task, to: CardStage): readonly CardStage[] => {
  const { stage, kind } = task.work;
  if (!isPhase(to) || !isFinished(to)) return [to];
  const stands = standsAt(task);
  // What it can never be is refused where it stands: it is not moved half the way first.
  if (to === 'proven' && falseStage(task, to) !== undefined) return [to];
  // A find-out that has its answer is done, whether it stood at work or not.
  if (kind === 'find-out' || (isFinished(stands) && stage !== 'dropped' && stage !== 'failed')) return [to];
  return [
    ...(stage === 'work' ? [] : (['work'] as const)),
    ...(kind === 'make' && to !== 'built' ? (['built'] as const) : []),
    to,
  ];
};

/** The tracked list with what triage raised: both lists together, a settled one stays settled, blocking when either says so. */
const discoveryOf = (work: WorkBlock): WorkDiscovery => {
  const held = work.discovery?.assumptions ?? [];
  const byText = new Map<string, TrackedAssumption>();
  for (const each of [
    ...held,
    ...(work.triage?.assumptions ?? []).map(raised => ({ ...raised, status: 'open' as const })),
  ]) {
    const known = byText.get(each.text);
    byText.set(each.text, known === undefined ? { ...each } : { ...known, blocking: known.blocking || each.blocking });
  }
  return { outcome: work.discovery?.outcome ?? null, assumptions: [...byText.values()] };
};

/** The yes a lead moves on without. */
const noYesNoun = ({ spec, kind }: WorkBlock): string => {
  if (spec?.approved !== undefined) return 'a new yes';
  if (kind === 'find-out') return 'an answer';
  return spec === undefined ? 'a plan with a yes' : 'a yes to its plan';
};

/**
 * What a drop allows: the sentence that refuses the caller (`drop`, asked of the one rule the bring back asks too), none when the caller may. A move that
 * asks no caller (the board's own re-judging of a task) takes nothing out of a drop: only a bring back does.
 */
const droppedRefusal = (task: Task, drop?: string | null): string | undefined =>
  task.dropped === null || drop === null
    ? undefined
    : (drop ?? `&${task.id} was dropped: only its bring back takes it out of the drop`);

/** A stage that would say something false of this task. */
const falseStage = (task: Task, to: CardPhase): string | undefined =>
  (to === 'built' || to === 'proven') && task.work.kind !== 'make'
    ? `built and proven are milestones of a make task, not of ${task.work.kind}: when it is over, it is done`
    : undefined;

/** Called proven with no check that proves it, or done while its plan asks for a proof that never came. */
const lacksProof = (task: Task, to: CardStage, hasProvenCheck: boolean): boolean =>
  (to === 'proven' && !hasProvenCheck) ||
  (to === 'done' &&
    task.work.kind === 'make' &&
    hasProvenCheck &&
    task.work.milestones?.provenAt === undefined &&
    standsAt(task) !== 'done');

export const correctedWork = (
  task: Task,
  request: CorrectionRequest,
  now: string,
  facts: CorrectionFacts = {},
): BoardResult<Correction, WorkRefusal> => {
  const { work } = task;
  const { stage: to } = request;
  const from = work.stage;
  const reason = request.reason ?? null;
  const holds = facts.holds ?? NO_HOLDS;
  const waiting = facts.waiting ?? [];
  const forbidden = NOT_BY_STAGE[to];
  if (forbidden !== undefined) return refuse(forbidden);
  if (from === 'superseded')
    return refuse(`&${task.id} was replaced by a newer task, and that one has the work now: this one does not move`);
  const over = droppedRefusal(task, facts.drop);
  if (over !== undefined) return refuse(over);

  const known = specFactsOf(work);
  const wrong = isPhase(to) ? falseStage(task, to) : undefined;
  if (wrong !== undefined) return refuse(wrong);
  const notes: string[] = [];
  const without: string[] = [];
  let discovery = discoveryOf(work);
  if (request.discovery !== undefined) {
    const recorded = from === 'discovery' ? recordedDiscovery(discovery, request.discovery) : undefined;
    // The move stands whatever is wrong with what came along with it: only that is left out, and the ferret reads why.
    if (recorded?.ok === true) discovery = recorded.value;
    else
      notes.push(
        `what discovery found was not written: ${recorded?.ok === false ? recorded.error.message : `it is written while a task stands in discovery, and this one stood at ${from}`}`,
      );
  }
  const context =
    work.triage === undefined
      ? undefined
      : phaseContextOf(work.triage, {
          ...known,
          unplanned: work.spec?.approved === undefined,
          resumeTo: work.resumeTo ?? null,
          assumptions: discovery.assumptions,
          discoveryOutcome: discovery.outcome,
        });
  const ordinary = context !== undefined && moveTo(from, to, context).ok && !(from === 'work' && to === 'spec');
  if (!ordinary && facts.leave !== true && (reason ?? '').trim() === '') without.push('a reason');

  const stands = standsAt(task);
  const back = isPhase(to) && rank(to) < rank(stands);
  if (work.ownerHold !== undefined && isPhase(to))
    without.push(`the owner’s answer to the stop of its loop (${work.ownerHold.words})`);
  if (lacksProof(task, to, known.hasProvenCheck)) without.push('the proof its plan asks for');

  const undone = isPhase(to) && isFinished(stands) && !isFinished(to);
  const deed = isDeed(task);
  if (to === 'stalled' && !['spec', 'plans', 'work'].includes(stands))
    return refuse(
      `stalled says that a task waits for a free place to work, and &${task.id} is at ${stands}: park it (fy task stage ${task.id} parked --reason "…")`,
    );
  if (isPhase(to)) {
    if (rank(to) >= rank('plans')) {
      if (work.triage === undefined && rank(stands) < rank('plans')) without.push('a triage');
      // A task that stands at work or later passed this gate when it began: there is no other way in, whatever it came from.
      const begins = rank(stands) < rank('work') || from === 'failed' || from === 'dropped';
      // What was agreed before a drop is over, so its yes is too.
      const usedNow = (deed && undone) || from === 'dropped';
      if (facts.leave !== true && (usedNow || (begins && yesThatCounts(task, to) === undefined)))
        without.push(noYesNoun(work));
    }
    if (facts.review !== undefined && isUnreviewed(task, to, facts.review))
      without.push(facts.review.kind === 'merge-built' ? 'its merge' : 'a look by anybody else');
    const parts = facts.parts ?? [];
    if (to === 'done' && parts.length > 0) without.push(endOfParts(parts));
    // The watch leaves a task that is over: from here it tells nothing of what is still open on it.
    if (to === 'done')
      for (const pr of livePrs(task).filter(prStillOpen))
        notes.push(
          `PR #${String(pr.number)}${pr.state === 'unknown' ? ' (GitHub was not asked about it yet)' : ''}, and this task tells you nothing of it any more (fy notice follow ${pr.url})`,
        );
    if (rank(to) >= rank('spec') && !back) {
      if (context === undefined) {
        if (!without.includes('a triage')) notes.push('nobody triaged it yet: fy task triage says its size and risk');
      } else if (!context.discoveryCleared) {
        const open = discovery.assumptions.filter(each => each.blocking && each.status === 'open').length;
        notes.push(
          open === 0
            ? 'its discovery has not ended clear'
            : `${open === 1 ? 'one question' : `${String(open)} questions`} of its discovery ${open === 1 ? 'is' : 'are'} open`,
        );
      }
      if (holds.scoping.length > 0)
        notes.push(`its scoping ${holds.scoping.map(each => formatTaskRef(each)).join(', ')} is open`);
    }
    if (from === 'triage' && holds.mitigation.length > 0)
      notes.push(
        `the harm comes first: its mitigation ${holds.mitigation.map(each => formatTaskRef(each)).join(', ')} is open`,
      );
    if (to === 'work' && known.splits && rank(stands) < rank('plans'))
      notes.push('its plan splits into parts, and they have no plans of their own');
    if (rank(to) >= rank('work') && !back && waiting.length > 0) notes.push(`it still waits on ${refs(waiting)}`);
  }

  const { proof: _ends, resumeTo: _returned, milestones: had, doneSignalledAt: signalled, ownerHold, ...kept } = work;
  const reached = (phase: 'built' | 'proven'): boolean => !isPhase(to) || rank(to) >= rank(phase);
  const builtAt = reached('built')
    ? (had?.builtAt ?? (to === 'built' || to === 'proven' ? now : undefined))
    : undefined;
  const provenAt = to === 'proven' ? now : reached('proven') ? had?.provenAt : undefined;
  const milestones = {
    ...(had?.earlier === undefined ? {} : { earlier: had.earlier }),
    ...(builtAt === undefined ? {} : { builtAt }),
    ...(provenAt === undefined ? {} : { provenAt }),
  };
  const side = !isPhase(to);
  const spec =
    kept.spec?.approved !== undefined && ((undone && deed) || from === 'dropped')
      ? (({ approved: _used, ...plan }) => plan)(kept.spec)
      : kept.spec;
  const next: WorkBlock = {
    ...kept,
    stage: to,
    ...(spec === undefined ? {} : { spec }),
    // Back to its plan it is no quick task any more: it takes a spec, the yes and its rounds like every other.
    ...(to === 'spec' && work.triage !== undefined ? { triage: withoutQuick(work.triage) } : {}),
    ...(work.triage === undefined && work.discovery === undefined && discovery.assumptions.length === 0
      ? {}
      : { discovery }),
    ...(signalled === undefined || to === 'done' || back || (from === 'work' && to === 'spec')
      ? {}
      : { doneSignalledAt: signalled }),
    ...(Object.keys(milestones).length === 0 ? {} : { milestones }),
    ...(side && stands !== 'done' ? { resumeTo: stands } : {}),
    ...(side && ownerHold !== undefined ? { ownerHold } : {}),
  };
  return boardOk({ work: next, from, to, reason, notes, without });
};

/** The task back at an earlier stage because the owner answered in the moment its lead said yes: a lead's yes moved it, and it counts no more. */
export const wentBack = (
  task: Task,
  stage: CardPhase,
  reason: string,
  context: Pick<TaskContext, 'now' | 'actor'>,
): Task => {
  const moved = correctedWork(task, { stage, reason }, context.now);
  if (!moved.ok) throw new BoardError(moved.error.code, moved.error.message);
  const { work, from, to } = moved.value;
  const lane = workLaneOfTask({ work, assignee: task.assignee }) ?? 'new';
  return withEvent({ ...task, work, laneId: lane }, { type: 'staged', from, to, reason, lane }, context);
};
