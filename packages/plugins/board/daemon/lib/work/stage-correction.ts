/**
 * "THE BOARD IS WRONG": A FERRET SAYS WHERE A TASK REALLY STANDS (docs/board.md "The board is wrong: say so"; the owner, 2026-12-26: "boards
 * should be EASILY changed by ferrets"). Forward and back, to any stage, with a reason. A step left out, a missing template, an open wait
 * is no refusal: the task moves and the line in its story says what is still open.
 *
 * WHAT STAYS A NO is what would claim a yes of the owner's, or make the board say something false. These gates hang on where the task GOES,
 * never on where it comes from. The Board's own moves do not come here: they keep the strict table (`stage-rules.ts`).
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
  MAX_TASK_NOTE_LENGTH,
  moveTo,
  phaseContextOf,
  type Task,
  type TrackedAssumption,
  type WorkBlock,
  type WorkDiscovery,
  type WorkDiscoveryRecord,
} from '../../../contract/index.ts';
import type { Waiting } from './dependencies.ts';
import { isDeed, yesThatCounts } from './his-yes.ts';
import { type Holds, NO_HOLDS } from './holds.ts';
import { type ReviewStanding, reviewRefusal } from './review-gate.ts';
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
  /** The task's lead asks: a yes, a look, a part or a hold that is missing is written down and holds nothing back. */
  readonly leads?: boolean;
}

export interface Correction extends StageChange {
  /** What is still open, for the story and for the answer. Empty: nothing. */
  readonly notes: readonly string[];
  /** What a lead moved it without, as nouns: `the owner’s yes to its plan`. Never a yes: the task's block says nothing of one. */
  readonly without: readonly string[];
}

const refuse = (message: string, code: BoardErrorCode = 'invalid'): BoardResult<never, WorkRefusal> =>
  boardErr({ code, message });

/** What a move left behind: `moved without the owner’s yes to its plan; still open: …`. */
export const openWords = (notes: readonly string[], without: readonly string[]): string =>
  [
    ...(without.length === 0 ? [] : [`moved without ${without.join(', and without ')}`]),
    ...(notes.length === 0 ? [] : [`still open: ${notes.join('; ')}`]),
  ].join('; ');

/** The same, as the task's story says it. */
export const openNote = (notes: readonly string[], without: readonly string[]): string =>
  openWords(notes, without).slice(0, MAX_TASK_NOTE_LENGTH);

const refs = (waiting: readonly Waiting[]): string => waiting.map(each => formatTaskRef(each.ref)).join(', ');

/** The command that puts a task where it truly stands. */
const nearest = (id: string, stage: CardPhase): string =>
  `It is truly at ${stage}: fy task stage ${id} ${stage} --reason "…"`;

/** The stages on the way to `to`, each a move with every check of its own: nothing is built that was never at work, nothing is done that was never built. */
export const roadTo = (task: Task, to: CardStage, leads = false): readonly CardStage[] => {
  const { stage, kind } = task.work;
  if (!isPhase(to) || !isFinished(to) || (task.work.ownerHold !== undefined && !leads)) return [to];
  const stands = standsAt(task);
  // What it can never be is refused where it stands: it is not moved half the way first.
  if (to === 'proven' && falseStage(task, to, specFactsOf(task.work).hasProvenCheck, leads) !== undefined) return [to];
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

/** Why a move that needs a yes has none, with the nearest stage that is true. */
const noYes = (task: Task, to: CardPhase, used: boolean): string => {
  const stands = standsAt(task);
  if (used)
    return `the yes to &${task.id} was used when it was ${isFinished(stands) ? stands : 'finished'}, so it cannot go to ${to} on it: it needs a new yes first. ${nearest(task.id, 'spec')}`;
  return `&${task.id} has no approved spec: write it (fy task spec) and get its yes (fy task approve) before it moves to ${to}${task.work.stage === 'spec' ? '' : `. ${nearest(task.id, 'spec')}`}`;
};

/** The yes a lead moves on without. */
const noYesNoun = ({ spec, kind }: WorkBlock): string => {
  if (spec?.approved !== undefined) return 'a new yes from the owner';
  if (kind === 'find-out') return 'an answer';
  return spec === undefined ? 'a plan the owner said yes to' : 'the owner’s yes to its plan';
};

/** What a drop allows: only one that is KNOWN to be a ferret's may be taken back, as far as the plan. The owner's stands, and so does one nobody can read any more. */
const droppedRefusal = (task: Task, to: CardStage, leads: boolean): string | undefined => {
  if (task.dropped === null) return undefined;
  const by = task.history.findLast(event => event.type === 'dropped')?.actor.kind;
  if (by !== 'ferret')
    return `${by === 'owner' ? `the owner dropped &${task.id}` : `no ferret is known to have dropped &${task.id}`}. Only the owner brings it back, on its page or with fy task bring-back ${task.id} in their own terminal`;
  // Not parked either: from there it would go on as what it was before the drop, with nobody's yes.
  return !leads && (!isPhase(to) || rank(to) > rank('spec'))
    ? `&${task.id} was dropped, and what was agreed about it is over. ${nearest(task.id, 'spec')}`
    : undefined;
};

/** A stage that would say something false of this task. */
const falseStage = (task: Task, to: CardPhase, hasProvenCheck: boolean, leads = false): string | undefined => {
  const { kind, milestones } = task.work;
  if ((to === 'built' || to === 'proven') && kind !== 'make')
    return `built and proven are milestones of a make task, not of ${kind}: when it is over, it is done`;
  if (!leads && to === 'proven' && !hasProvenCheck)
    return `the spec of &${task.id} has no proof check to pass, so nothing proved it: it is built, or done`;
  if (
    !leads &&
    to === 'done' &&
    kind === 'make' &&
    hasProvenCheck &&
    milestones?.provenAt === undefined &&
    standsAt(task) !== 'done'
  )
    return `the spec of &${task.id} has a proof check, so the task is proven before it is done. ${nearest(task.id, 'built')}`;
  return undefined;
};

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
  const leads = facts.leads === true;
  const over = droppedRefusal(task, to, leads);
  if (over !== undefined) return refuse(over);

  const known = specFactsOf(work);
  const wrong = isPhase(to) ? falseStage(task, to, known.hasProvenCheck, facts.leads) : undefined;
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
  if (!ordinary && facts.leave !== true && (reason ?? '').trim() === '') {
    if (!leads)
      return refuse(`say why &${task.id} is at ${to} and not at ${from}: fy task stage ${task.id} ${to} --reason "…"`);
    without.push('a reason');
  }

  const stands = standsAt(task);
  const back = isPhase(to) && rank(to) < rank(stands);
  // The rounds stopped it, and only the owner lets it go on. A step back does not end that: it is written down and waits with the task.
  if (work.ownerHold !== undefined && isPhase(to) && !leads) {
    if (!back)
      return refuse(
        `&${task.id} is held for the owner: the rounds stopped it (${work.ownerHold.words}). Only the owner's choice sends it back to ${to}`,
        'blocked-by',
      );
    const { proof: _ends, ...held } = work;
    return boardOk({
      work: { ...held, stage: 'parked', resumeTo: to },
      from,
      to: 'parked',
      reason,
      notes: [
        `it is held for the owner (${work.ownerHold.words}), so it is parked: it goes on at ${to} after the owner's answer`,
      ],
      without,
    });
  }

  if (work.ownerHold !== undefined && isPhase(to))
    without.push(`the owner’s answer to the stop of its loop (${work.ownerHold.words})`);
  if (leads && isPhase(to) && falseStage(task, to, known.hasProvenCheck) !== undefined)
    without.push('the proof its plan asks for');

  const undone = isPhase(to) && isFinished(stands) && !isFinished(to);
  const deed = isDeed(task);
  if (to === 'stalled' && !['spec', 'plans', 'work'].includes(stands))
    return refuse(
      `stalled says that a task waits for a free place to work, and &${task.id} is at ${stands}: park it (fy task stage ${task.id} parked --reason "…")`,
    );
  // Parked, a failed task goes on where it was: with no yes that counts it would come to work past the question below.
  if (
    !leads &&
    !isPhase(to) &&
    from === 'failed' &&
    rank(stands) >= rank('work') &&
    yesThatCounts(task, 'work') === undefined
  )
    return refuse(noYes(task, 'work', work.spec?.approved !== undefined), 'blocked-by');
  if (isPhase(to)) {
    if (rank(to) >= rank('plans')) {
      if (work.triage === undefined && !leads)
        return refuse(`&${task.id} has no triage record: write it first (fy task triage), then move it`);
      if (work.triage === undefined && rank(stands) < rank('plans')) without.push('a triage');
      // A task that stands at work or later passed this gate when it began: there is no other way in, whatever it came from.
      const begins = rank(stands) < rank('work') || from === 'failed' || from === 'dropped';
      // What was agreed before a drop is over, so its yes is too.
      const usedNow = (deed && undone) || from === 'dropped';
      if (facts.leave !== true && (usedNow || (begins && yesThatCounts(task, to) === undefined))) {
        if (leads) without.push(noYesNoun(work));
        else return refuse(noYes(task, to, usedNow || work.spec?.approved !== undefined), 'blocked-by');
      }
    }
    const unreviewed = facts.review === undefined ? null : reviewRefusal(task, to, facts.review);
    if (unreviewed !== null) {
      if (!leads) return refuse(unreviewed, 'blocked-by');
      without.push(facts.review?.kind === 'merge-built' ? 'its merge' : 'a look by anybody else');
    }
    const parts = facts.parts ?? [];
    if (to === 'done' && parts.length > 0) {
      if (leads) without.push(`the end of its own part${parts.length === 1 ? '' : 's'} ${refs(parts)}`);
      else
        return refuse(
          `&${task.id} is not done while its own part${parts.length === 1 ? '' : 's'} ${refs(parts)} ${parts.length === 1 ? 'is' : 'are'} open. ${nearest(task.id, stands)}`,
          'blocked-by',
        );
    }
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
    ...(signalled === undefined || back || (from === 'work' && to === 'spec') ? {} : { doneSignalledAt: signalled }),
    ...(Object.keys(milestones).length === 0 ? {} : { milestones }),
    ...(side && stands !== 'done' ? { resumeTo: stands } : {}),
    ...(side && ownerHold !== undefined ? { ownerHold } : {}),
  };
  return boardOk({ work: next, from, to, reason, notes, without });
};
