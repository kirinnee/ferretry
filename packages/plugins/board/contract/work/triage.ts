/**
 * THE TRIAGE RECORD and the three rules that read it (`work-model.md` "Triage"). Triage runs every time, is cheap, and
 * never researches: it answers six fixed yes/no questions, sizes the task, tags the risk, and says where the task goes.
 *
 * WHY fixed questions: a checklist gives a weaker model nothing to improvise, and the same answers always give the same
 * bucket, so the route is a pure function of what was written down.
 */
import { z } from 'zod';
import {
  AssumptionSchema,
  MAX_TRIAGE_ASSUMPTIONS,
  type DiscoveryOutcome,
  discoveryDone,
  InquiryKindSchema,
  type TrackedAssumption,
  trackAssumptions,
} from './discovery.ts';
import {
  RiskLevelSchema,
  RiskTagSchema,
  type RiskLevel,
  TypedKindSchema,
  WorkKindSchema,
  type WorkSize,
  WorkSizeSchema,
} from './kinds.ts';
import type { CardPhase, TransitionContext } from './phases.ts';

/** The six questions, in the model's order. Each is answered yes (`true`) or no (`false`). */
export const CLARITY_QUESTIONS = {
  doneCheckable: 'Is done stated as something checkable?',
  placeKnown: 'Is the place to change known?',
  approachKnown: 'Is the approach either given or obvious?',
  inputsReachable: 'Are all inputs reachable (repos, access, secrets)?',
  noBlockingUnknowns: 'Are there no blocking unknowns?',
  easyToUndo: 'Is it easy to undo?',
} as const;
export type ClarityQuestion = keyof typeof CLARITY_QUESTIONS;

export const ClarityAnswersSchema = z.strictObject({
  doneCheckable: z.boolean(),
  placeKnown: z.boolean(),
  approachKnown: z.boolean(),
  inputsReachable: z.boolean(),
  noBlockingUnknowns: z.boolean(),
  easyToUndo: z.boolean(),
});
export type ClarityAnswers = z.infer<typeof ClarityAnswersSchema>;

/**
 * The checklist plus the one judgement the six answers cannot carry: is the GOAL itself unclear? Question 1 or 5 being
 * "no" only makes the task `vague` when it is.
 */
export const ClaritySchema = z.strictObject({ answers: ClarityAnswersSchema, goalUnclear: z.boolean() });
export type Clarity = z.infer<typeof ClaritySchema>;

export const CLARITY_BUCKETS = ['clear', 'partly', 'vague'] as const;
export const ClarityBucketSchema = z.enum(CLARITY_BUCKETS);
export type ClarityBucket = z.infer<typeof ClarityBucketSchema>;

/**
 * All yes = clear. Any of questions 1 or 5 "no" = vague if the goal itself is unclear, else partly. Anything else = partly.
 */
export const clarityBucket = (clarity: Clarity): ClarityBucket => {
  const { answers, goalUnclear } = clarity;
  if (Object.values(answers).every(Boolean)) return 'clear';
  const coreMissing = !answers.doneCheckable || !answers.noBlockingUnknowns;
  return coreMissing && goalUnclear ? 'vague' : 'partly';
};

/** Performance is optional: the parameters in rank order, and whether "good" is a number or how it feels. */
export const PerformanceSchema = z.strictObject({
  /** Ranked: the position IS the priority, so a parameter listed twice would rank itself against itself. */
  params: z
    .array(z.string().min(1))
    .min(1)
    .refine(params => new Set(params.map(param => param.trim().toLowerCase())).size === params.length, {
      message: 'ranked parameters must be unique',
    }),
  mode: z.enum(['absolute', 'felt']),
});
export type Performance = z.infer<typeof PerformanceSchema>;

export const TriageRiskSchema = z.strictObject({
  level: RiskLevelSchema,
  tags: z.array(RiskTagSchema).default([]),
});
export type TriageRisk = z.infer<typeof TriageRiskSchema>;

const TriageRecordShape = z.strictObject({
  kind: WorkKindSchema,
  size: WorkSizeSchema,
  clarity: ClaritySchema,
  assumptions: z.array(AssumptionSchema).max(MAX_TRIAGE_ASSUMPTIONS).default([]),
  /** `null`: no discovery asked for. Otherwise the inquiry kinds needed, at least one. */
  discovery: z
    .array(InquiryKindSchema)
    .min(1)
    .refine(kinds => new Set(kinds).size === kinds.length, { message: 'inquiry kinds must be unique' })
    .nullable(),
  risk: TriageRiskSchema,
  performance: PerformanceSchema.optional(),
  /** Prod down, data loss in progress, a leak: mitigate first, then investigate, then the real fix. */
  emergency: z.boolean(),
  /**
   * Set only by the Board's own quick start (a ferret started or claimed an untriaged task): there is no spec step, so the
   * task goes from triage straight to work and is built by its merged PR. A person's or ferret's triage never sets it.
   */
  quick: z.literal(true).optional(),
});

/**
 * The bucket and the discovery list must tell the same story: `partly` is "discovery then spec", so it names at least one
 * inquiry kind; `clear` has nothing left to find out, so it names none. (`vague` goes to a scoping find-out with the
 * owner, so its list names `scoping`.) Without this, a task could be sent to Discovery with nothing to run.
 *
 * The assumption list and answer 5 ("no blocking unknowns") must tell the same story in BOTH directions: a blocking
 * assumption contradicts a yes, and a no must name what is unknown (at least one blocking assumption), so Discovery has
 * something to settle. A vague task's unclear goal is itself a blocking unknown, so it carries one too.
 */
/** One place the record disagrees with itself: the path of the field that has to change, and the sentence that says why. */
export interface TriageDisagreement {
  readonly path: readonly string[];
  readonly message: string;
}

const DISCOVERY_PATH = ['discovery'] as const;
const QUESTION_FIVE_PATH = ['clarity', 'answers', 'noBlockingUnknowns'] as const;
const ASSUMPTIONS_PATH = ['assumptions'] as const;

/**
 * EVERY disagreement, each on the path of the field that must change (reviewer item A10: they all sat on `discovery`, so a form
 * could not point at the answer or the list at fault). The first one is what {@link triageDisagreement} says.
 */
export const triageDisagreements = (record: z.infer<typeof TriageRecordShape>): readonly TriageDisagreement[] => {
  const found: TriageDisagreement[] = [];
  const bucket = clarityBucket(record.clarity);
  // Only a Discovery has a discovery (27 Dec 2026): another kind whose "no" blocks nothing goes to its spec, which answers it.
  if (
    bucket === 'partly' &&
    record.discovery === null &&
    (record.kind === 'find-out' || !record.clarity.answers.noBlockingUnknowns)
  ) {
    found.push({
      path: DISCOVERY_PATH,
      message: 'a partly clear task needs discovery: name at least one inquiry kind',
    });
  }
  if (bucket === 'clear' && record.discovery !== null) {
    found.push({
      path: DISCOVERY_PATH,
      message: 'a clear task has nothing left to find out: discovery must be null',
    });
  }
  if (bucket === 'vague' && !(record.discovery ?? []).includes('scoping')) {
    found.push({
      path: DISCOVERY_PATH,
      message: 'a vague task is scoped with the owner first: discovery must name scoping',
    });
  }
  const hasBlocking = record.assumptions.some(assumption => assumption.blocking);
  // A vague task's blocking assumption IS its unclear goal, which question 5 need not cover: only the others contradict.
  if (record.clarity.answers.noBlockingUnknowns && hasBlocking && bucket !== 'vague') {
    found.push({
      path: ASSUMPTIONS_PATH,
      message:
        'a blocking assumption is open, so "no blocking unknowns" cannot be yes: answer no or clear the assumption',
    });
  }
  if (!record.clarity.answers.noBlockingUnknowns && !hasBlocking) {
    found.push({
      path: QUESTION_FIVE_PATH,
      message:
        'a blocking unknown was declared (question 5 is no): list it as a blocking assumption so discovery has it to settle',
    });
  }
  if (bucket === 'vague' && !hasBlocking) {
    found.push({
      path: ASSUMPTIONS_PATH,
      message: 'a vague task has an unclear goal: list it as a blocking assumption so scoping has it to settle',
    });
  }
  return found;
};

/** The first disagreement's sentence, or `null` when the record tells one story. */
export const triageDisagreement = (record: z.infer<typeof TriageRecordShape>): string | null =>
  triageDisagreements(record)[0]?.message ?? null;

/** The answers of a triage as somebody typed them: the shape alone, with `discovery` for `find-out`. */
export const GivenTriageSchema = TriageRecordShape.extend({ kind: TypedKindSchema });
export type GivenTriage = z.infer<typeof GivenTriageSchema>;

export const TriageRecordSchema = TriageRecordShape.superRefine((record, ctx) => {
  for (const { path, message } of triageDisagreements(record))
    ctx.addIssue({ code: 'custom', path: [...path], message });
});
export type TriageRecord = z.infer<typeof TriageRecordSchema>;

export const SPEC_DEPTHS = ['minimal', 'standard', 'full'] as const;
export const SpecDepthSchema = z.enum(SPEC_DEPTHS);
export type SpecDepth = z.infer<typeof SpecDepthSchema>;

const DEPTH_RANK: Readonly<Record<SpecDepth, number>> = { minimal: 0, standard: 1, full: 2 };

/** Whether `depth` asks for at least as much of the template as `floor`. */
export const depthAtLeast = (depth: SpecDepth, floor: SpecDepth): boolean => DEPTH_RANK[depth] >= DEPTH_RANK[floor];

const SIZE_BASE: Readonly<Record<WorkSize, number>> = { tiny: 0, small: 1, medium: 1, large: 2 };
const RISK_FLOOR: Readonly<Record<RiskLevel, number>> = { low: 0, medium: 1, high: 2 };
const DEPTHS_BY_RANK: readonly SpecDepth[] = ['minimal', 'standard', 'full'];

/**
 * How much of the spec template must be filled. Size sets a base, an unclear task (partly or vague) adds one step, and
 * RISK sets a floor the other two cannot go under: a tiny, clear auth change is still a `full` spec.
 */
export const depthOf = (size: WorkSize, bucket: ClarityBucket, risk: RiskLevel): SpecDepth => {
  const bump = bucket === 'clear' ? 0 : 1;
  const rank = Math.max(Math.min(2, SIZE_BASE[size] + bump), RISK_FLOOR[risk]);
  return DEPTHS_BY_RANK[rank] ?? 'full';
};

/** The depth a whole record asks for. */
export const triageDepth = (record: TriageRecord): SpecDepth =>
  depthOf(record.size, clarityBucket(record.clarity), record.risk.level);

export const TRIAGE_ROUTES = ['spec', 'discovery', 'scoping-with-owner', 'mitigate-first'] as const;
export type TriageRoute = (typeof TRIAGE_ROUTES)[number];

/**
 * Where a triaged task goes next. An emergency comes first whatever the clarity (stop the harm, then think). Then vague
 * = a scoping find-out with the owner, partly = discovery, clear = the spec. A `clear` task that triage still listed
 * discovery kinds for goes to the spec: all-yes means there is nothing left to find out.
 */
export const routeAfterTriage = (record: TriageRecord): TriageRoute => {
  if (record.emergency) return 'mitigate-first';
  const bucket = clarityBucket(record.clarity);
  if (record.kind === 'find-out') return 'discovery';
  if (bucket === 'vague') return 'scoping-with-owner';
  return bucket === 'partly' && record.discovery !== null ? 'discovery' : 'spec';
};

/** What the spec and the task's history add to a triage record to make the context every phase move reads. */
export interface PhaseFacts {
  /** The spec says it splits, so work starts from plans. */
  readonly splits: boolean;
  /** The spec has a proof check. */
  readonly hasProvenCheck: boolean;
  /** The task holds no approved spec. */
  readonly unplanned?: boolean;
  /** The phase a parked or stalled task returns to. */
  readonly resumeTo: CardPhase | null;
  /** Discovery's assumptions as settled so far. Omitted: none are settled yet, so triage's own are all open. */
  readonly assumptions?: readonly TrackedAssumption[];
  /**
   * How Discovery ended, or `null` while it has not ended. When triage asked for discovery, it is the END that clears
   * it: only `clear` does, and `inconclusive`, `fanned-out` or no outcome at all keep it closed.
   */
  readonly discoveryOutcome: DiscoveryOutcome | null;
}

/**
 * The ONE place the phase context is derived from a triage record: discovery is needed exactly when the record names
 * inquiry kinds. It is cleared when no blocking assumption is still open AND, when discovery was asked for, it has
 * ENDED `clear`: an empty assumption list alone is vacuous (a partly task with only questions 2-4 "no" lists none), so
 * it cannot stand in for the inquiries having run. Callers never set either by hand,
 * so the route triage gives and the moves the phases allow cannot disagree. (`mitigate-first` is the one route that
 * is not a phase: the mitigation is an `act` child task, and this task still reads its own phases as usual.)
 */
export const phaseContextOf = (record: TriageRecord, facts: PhaseFacts): TransitionContext => {
  const needsDiscovery = record.discovery !== null;
  const started = trackAssumptions(record.assumptions);
  const tracked = facts.assumptions ?? (started.ok ? started.value : undefined);
  // A list the store would refuse is never taken as settled: no cut list stands in for the whole.
  const assumptionsSettled = tracked !== undefined && discoveryDone(tracked);
  // A Discovery at work IS the finding out: what it does not know yet is its job, and holds nothing back.
  const itsJob = record.kind === 'find-out' && record.quick === true;
  return {
    kind: record.kind,
    needsDiscovery,
    discoveryCleared:
      itsJob || (assumptionsSettled && (!needsDiscovery || facts.discoveryOutcome?.outcome === 'clear')),
    splits: facts.splits,
    hasProvenCheck: facts.hasProvenCheck,
    resumeTo: facts.resumeTo,
    quick: record.quick === true,
    ...(facts.unplanned === undefined ? {} : { unplanned: facts.unplanned }),
  };
};
