/**
 * THE TRIAGE RECORD and the three rules that read it (`work-model.md` "Triage"). Triage runs every time, is cheap, and
 * never researches: it answers six fixed yes/no questions, sizes the task, tags the risk, and says where the task goes.
 *
 * WHY fixed questions: a checklist gives a weaker model nothing to improvise, and the same answers always give the same
 * bucket, so the route is a pure function of what was written down.
 */
import { z } from 'zod';
import { AssumptionSchema, InquiryKindSchema } from './discovery.ts';
import {
  RiskLevelSchema,
  RiskTagSchema,
  type RiskLevel,
  WorkKindSchema,
  type WorkSize,
  WorkSizeSchema,
} from './kinds.ts';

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
  params: z.array(z.string().min(1)).min(1),
  mode: z.enum(['absolute', 'felt']),
});
export type Performance = z.infer<typeof PerformanceSchema>;

export const TriageRiskSchema = z.strictObject({
  level: RiskLevelSchema,
  tags: z.array(RiskTagSchema).default([]),
});
export type TriageRisk = z.infer<typeof TriageRiskSchema>;

export const TriageRecordSchema = z.strictObject({
  kind: WorkKindSchema,
  size: WorkSizeSchema,
  clarity: ClaritySchema,
  assumptions: z.array(AssumptionSchema).default([]),
  /** `null`: no discovery asked for. Otherwise the inquiry kinds needed, at least one. */
  discovery: z.array(InquiryKindSchema).min(1).nullable(),
  risk: TriageRiskSchema,
  performance: PerformanceSchema.optional(),
  /** Prod down, data loss in progress, a leak: mitigate first, then investigate, then the real fix. */
  emergency: z.boolean(),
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
  if (bucket === 'vague') return 'scoping-with-owner';
  return bucket === 'partly' ? 'discovery' : 'spec';
};
