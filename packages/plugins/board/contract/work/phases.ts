/**
 * THE PHASES OF A TASK and the only moves between them (`work-model.md` "Phases of a task").
 *
 *   triage -> (discovery) -> spec -> (plans) -> work -> built -> (proven) -> done
 *
 * Side states: `parked` (not now), `superseded`, `dropped`, `stalled` (over capacity), `failed` (deadline passed).
 *
 * WHY a table and not scattered ifs: the board, the scheduler and the round loop all move tasks, and one function that
 * says "this move is refused, and why" keeps them from each inventing a different lifecycle. Every function is total.
 */
import { z } from 'zod';
import { type BoardResult, boardErr, boardOk } from '../refs.ts';
import type { WorkKind } from './kinds.ts';

export const CARD_PHASES = ['triage', 'discovery', 'spec', 'plans', 'work', 'built', 'proven', 'done'] as const;
export const CardPhaseSchema = z.enum(CARD_PHASES);
export type CardPhase = z.infer<typeof CardPhaseSchema>;

export const CARD_STATES = ['parked', 'superseded', 'dropped', 'stalled', 'failed'] as const;
export const CardStateSchema = z.enum(CARD_STATES);
export type CardState = z.infer<typeof CardStateSchema>;

/** Where a task is: one of its phases or one of the side states. */
export const CardStageSchema = z.enum([...CARD_PHASES, ...CARD_STATES]);
export type CardStage = z.infer<typeof CardStageSchema>;

/** The facts a move depends on. Triage and the spec decide them; this module only reads them. */
export interface TransitionContext {
  readonly kind: WorkKind;
  /** Triage said discovery is needed, so the spec may not start until it ends. */
  readonly needsDiscovery: boolean;
  /** The spec says it splits, so work starts from plans. */
  readonly splits: boolean;
  /** The spec has a proof check, so a make task is `proven` after `built`. */
  readonly hasProvenCheck: boolean;
  /**
   * Discovery is over: it ended `clear` with no blocking assumption open (`discoveryDone`), or triage asked for none and
   * none is open. The spec and every
   * phase after it need it, however the task gets there (forward, or back from parked or stalled): see
   * `pastDiscovery`. Derive it with `phaseContextOf` so one owner decides it.
   */
  readonly discoveryCleared: boolean;
  /** The phase a parked or stalled task returns to; `null` when none was recorded. */
  readonly resumeTo: CardPhase | null;
  /** The task was started without triage (a quick start): it has no spec step and goes from triage straight to work. */
  readonly quick: boolean;
  /** It holds no plan with a yes (absent: not said). At work that is a task the owner let begin without one. */
  readonly unplanned?: boolean;
}

export type MoveRefusalCode =
  | 'no-such-move'
  | 'terminal'
  | 'discovery-required'
  | 'discovery-not-needed'
  | 'discovery-open'
  | 'plans-required'
  | 'plans-not-needed'
  | 'no-milestones-for-kind'
  | 'proof-required'
  | 'no-proof-check'
  | 'resume-target-mismatch'
  | 'resume-target-invalid'
  | 'no-resume-target';

export interface MoveRefusal {
  readonly code: MoveRefusalCode;
  readonly reason: string;
}

/** The phases that come after discovery: a task stands on one only once `pastDiscovery`. */
const AFTER_DISCOVERY: readonly CardPhase[] = ['spec', 'plans', 'work', 'built', 'proven', 'done'];

const isAfterDiscovery = (stage: CardStage): boolean => (AFTER_DISCOVERY as readonly CardStage[]).includes(stage);

/**
 * THE one guard on reaching the spec or anything later: no blocking assumption may be open. Every route there goes
 * through it (forward moves, `reachable`, so a resume too), so no side state can walk round an open Discovery.
 */
const pastDiscovery = (ctx: TransitionContext): boolean => ctx.discoveryCleared;

const TERMINAL: readonly CardStage[] = ['done', 'superseded', 'dropped'];

/** A task at one of these is finished for good: nothing moves it any more (a new task is a new task). */
export const isTerminalStage = (stage: CardStage): boolean => TERMINAL.includes(stage);

/** Phases a task may be parked, dropped or superseded from: every one that is not finished. */
const ACTIVE_PHASES: readonly CardPhase[] = ['triage', 'discovery', 'spec', 'plans', 'work', 'built', 'proven'];
/** Phases where a task is ready or running, so capacity can stall it. */
const SCHEDULABLE_PHASES: readonly CardPhase[] = ['spec', 'plans', 'work'];

/**
 * Whether a task of this context can ever stand at `phase`: discovery only when triage asked for it, plans only when the
 * spec splits, and the built / proven milestones only for a make task (proven only with a proof check).
 */
const reachable = (phase: CardPhase, ctx: TransitionContext): boolean => {
  if (isAfterDiscovery(phase) && !pastDiscovery(ctx)) return false;
  switch (phase) {
    case 'discovery':
      return ctx.needsDiscovery;
    case 'plans':
      return ctx.splits;
    case 'built':
      return ctx.kind === 'make';
    case 'proven':
      return ctx.kind === 'make' && ctx.hasProvenCheck;
    default:
      return true;
  }
};

/**
 * The only phase a parked or stalled task may return to: the one it left, and only when the side state could have been
 * entered from it (parked from any unfinished phase, stalled from a schedulable one) on a task that has that phase.
 */
const resumeTarget = (from: 'parked' | 'stalled', ctx: TransitionContext): CardPhase | null => {
  const enterableFrom = from === 'parked' ? ACTIVE_PHASES : SCHEDULABLE_PHASES;
  const target = ctx.resumeTo;
  return target !== null && enterableFrom.includes(target) && reachable(target, ctx) ? target : null;
};

const isPhase = (stage: CardStage): stage is CardPhase => (CARD_PHASES as readonly string[]).includes(stage);

/** The next phase a task normally reaches, or `null` at the end. It never skips an optional phase the context requires. */
export const nextPhase = (from: CardPhase, ctx: TransitionContext): CardPhase | null => {
  switch (from) {
    case 'triage':
      if (ctx.quick) return 'work';
      return ctx.needsDiscovery ? 'discovery' : 'spec';
    case 'discovery':
      return 'spec';
    case 'spec':
      return ctx.splits ? 'plans' : 'work';
    case 'plans':
      return 'work';
    case 'work':
      return ctx.kind === 'make' ? 'built' : 'done';
    // built and proven are make milestones: a task of another kind never stands on them, so nothing follows.
    case 'built':
      if (ctx.kind !== 'make') return null;
      return ctx.hasProvenCheck ? 'proven' : 'done';
    case 'proven':
      return ctx.kind === 'make' ? 'done' : null;
    case 'done':
      return null;
  }
};

/**
 * The one way back: a make task that stands at work with NO approved plan (it was tiny, nobody triaged it, or the owner let it begin
 * without one) and turns out to need it.
 * With an approved spec there is none: that plan is superseded, with the owner's words.
 */
const backToPlan = (from: CardPhase, ctx: TransitionContext): boolean =>
  from === 'work' && ctx.kind === 'make' && (ctx.quick || ctx.unplanned === true) && pastDiscovery(ctx);

/** Every stage a task at `from` may move to under `ctx`, in a stable order: forward first, then the side states. */
export const allowedMoves = (from: CardStage, ctx: TransitionContext): readonly CardStage[] => {
  if (isTerminalStage(from)) return [];
  if (isPhase(from)) {
    // Discovery ends only when no blocking assumption is left open; until then it cannot hand over to the spec.
    const next = nextPhase(from, ctx);
    const forward = next !== null && isAfterDiscovery(next) && !pastDiscovery(ctx) ? null : next;
    return [
      ...(forward === null ? [] : [forward]),
      ...(backToPlan(from, ctx) ? (['spec'] as const) : []),
      ...(ACTIVE_PHASES.includes(from) ? (['parked'] as const) : []),
      ...(SCHEDULABLE_PHASES.includes(from) ? (['stalled'] as const) : []),
      ...(ACTIVE_PHASES.includes(from) ? (['failed', 'superseded', 'dropped'] as const) : []),
    ];
  }
  if (from === 'parked') {
    const back = resumeTarget(from, ctx);
    return [...(back === null ? [] : [back]), 'superseded', 'dropped'];
  }
  if (from === 'stalled') {
    const back = resumeTarget(from, ctx);
    return [...(back === null ? [] : [back]), 'parked', 'failed', 'superseded', 'dropped'];
  }
  // failed: the deadline passed; the owner or lead decides whether to park, replace or drop it.
  return ['parked', 'superseded', 'dropped'];
};

const refuseFor = (from: CardStage, to: CardStage, ctx: TransitionContext): MoveRefusal => {
  if (isTerminalStage(from)) {
    return { code: 'terminal', reason: `a task that is ${from} does not move any more` };
  }
  if ((from === 'parked' || from === 'stalled') && isPhase(to)) {
    if (ctx.resumeTo === null) {
      return { code: 'no-resume-target', reason: `a ${from} task returns to the phase it left, and none was recorded` };
    }
    if (ctx.resumeTo !== to) {
      return { code: 'resume-target-mismatch', reason: `a ${from} task returns to ${ctx.resumeTo}, not ${to}` };
    }
    if (isAfterDiscovery(to) && !pastDiscovery(ctx)) {
      return {
        code: 'discovery-open',
        reason: `discovery has not ended clear with every blocking assumption settled, so a ${from} task cannot resume at ${to}`,
      };
    }
    return {
      code: 'resume-target-invalid',
      reason: `a task cannot be ${from} at ${to} on a ${ctx.kind} task: it could not have been ${from} there`,
    };
  }
  if (from === 'triage' && to === 'spec' && ctx.needsDiscovery) {
    return {
      code: 'discovery-required',
      reason: 'triage asked for discovery: it runs before the spec, never inside it',
    };
  }
  if (isPhase(from) && isAfterDiscovery(to) && !pastDiscovery(ctx)) {
    return {
      code: 'discovery-open',
      reason: 'discovery has not ended clear with every blocking assumption settled, so the task cannot move past it',
    };
  }
  if (from === 'triage' && to === 'discovery') {
    return { code: 'discovery-not-needed', reason: 'triage did not ask for discovery' };
  }
  if (from === 'spec' && to === 'work' && ctx.splits) {
    return { code: 'plans-required', reason: 'the spec splits, so the plans come before the work' };
  }
  if (from === 'spec' && to === 'plans') {
    return { code: 'plans-not-needed', reason: 'the spec does not split' };
  }
  if ((from === 'work' && to === 'built') || to === 'proven') {
    if (ctx.kind !== 'make') {
      return {
        code: 'no-milestones-for-kind',
        reason: `built and proven are milestones of a make task, not of ${ctx.kind}`,
      };
    }
  }
  if (from === 'work' && to === 'done' && ctx.kind === 'make') {
    return { code: 'proof-required', reason: 'a make task is built first, then done' };
  }
  if (from === 'built' && to === 'done' && ctx.hasProvenCheck) {
    return { code: 'proof-required', reason: 'the spec has a proof check, so the task is proven before it is done' };
  }
  if (from === 'built' && to === 'proven' && !ctx.hasProvenCheck) {
    return { code: 'no-proof-check', reason: 'the spec has no proof check to pass' };
  }
  return { code: 'no-such-move', reason: `a task at ${from} cannot move to ${to}` };
};

/** Make a move, or refuse it with the reason. The refusal names the rule, so a caller can say it out loud. */
export const moveTo = (from: CardStage, to: CardStage, ctx: TransitionContext): BoardResult<CardStage, MoveRefusal> =>
  allowedMoves(from, ctx).includes(to) ? boardOk(to) : boardErr(refuseFor(from, to, ctx));
