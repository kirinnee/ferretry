/**
 * THE ROUND STORE'S WORDS (work-model.md "The make-task loop", E9): what a reviewer SENDS, what the daemon ANSWERS, and the
 * vocabularies the tables check. The shapes of a finding and a ruling are the round rules' own (`round/finding.ts`,
 * `round/ruling.ts`), called and never copied: a reviewer's submission is a finding with the three facts the ENGINE owns left
 * out. A reviewer never sends the finding's `id` (the engine mints it, so two raises are never confused) and never names itself
 * (the credential does). It may name an `issue` it has been handed (the same problem again) or leave it out for the engine to
 * mint a new one.
 */
import { CardIdSchema } from '@ferretry/plugin-board/contract';
import { z } from 'zod';
import { ShaSchema } from './round/judge.ts';
import { EvidenceKindSchema, FindingSchema, LensSchema, SeveritySchema } from './round/finding.ts';
import { RulingSchema } from './round/ruling.ts';

/** The task a round belongs to, as the path names it: `F12` (a leading `&` is the reference sigil and is dropped by the caller). */
export const RoundTaskSchema = CardIdSchema;
export type RoundTask = z.infer<typeof RoundTaskSchema>;

/** Where a round is. The runner (E10) moves it; a reviewer's words are taken only while it is `reviewing`. */
export const ROUND_STATES = ['building', 'reviewing', 'judging', 'closed'] as const;
export const RoundStateSchema = z.enum(ROUND_STATES);
export type RoundState = z.infer<typeof RoundStateSchema>;

/** The ferrets the engine starts in a round. Only a `reviewer` may submit findings and a verdict. */
export const ROUND_ROLES = ['builder', 'fixer', 'reviewer', 'verifier'] as const;
export const RoundRoleSchema = z.enum(ROUND_ROLES);
export type RoundRole = z.infer<typeof RoundRoleSchema>;

/** At most this many findings in one round and in one submission: a loop that finds more has a different problem. */
export const MAX_FINDINGS_PER_ROUND = 200;
export const MAX_FINDINGS_PER_SUBMISSION = 25;
/** Bounds on the words, so a page of findings always fits one read of the store. */
const MAX_TEXT = 2000;
const MAX_EVIDENCE = 5;

const Words = (max: number) => z.string().trim().min(1).max(max);

/**
 * One finding as a reviewer sends it. The bounds are the boundary's (`FindingSchema` has none); the assembled finding is parsed by
 * `FindingSchema` itself before it is stored or returned, so the rule shape stays the single definition.
 */
export const FindingSubmissionSchema = z.strictObject({
  /** An issue the reviewer was handed, to say "this problem again"; absent when the problem is new. */
  issue: Words(64).optional(),
  lens: LensSchema,
  file: Words(500).optional(),
  line: z.number().int().min(1).max(10_000_000).optional(),
  severity: SeveritySchema,
  text: Words(MAX_TEXT),
  evidence: z.array(z.strictObject({ kind: EvidenceKindSchema, detail: Words(MAX_TEXT) })).max(MAX_EVIDENCE),
  outsideDiff: z.boolean(),
  reachPath: Words(1000).optional(),
});
export type FindingSubmission = z.infer<typeof FindingSubmissionSchema>;

export const FindingsRequestSchema = z.strictObject({
  findings: z.array(FindingSubmissionSchema).min(1).max(MAX_FINDINGS_PER_SUBMISSION),
});
export type FindingsRequest = z.infer<typeof FindingsRequestSchema>;

/** A reviewer's verdict about ONE commit: the one it reviewed, which must still be the head when it is sent. */
export const VerdictRequestSchema = z.strictObject({
  verdict: z.enum(['ready', 'blocked']),
  sha: ShaSchema,
});
export type VerdictRequest = z.infer<typeof VerdictRequestSchema>;

/** What a person ruling may say, bounded so a ruling row always fits one read of the store. */
export const RulingWordsSchema = z.strictObject({
  ruledBy: Words(200),
  reason: Words(MAX_TEXT),
  given: z.array(z.strictObject({ kind: EvidenceKindSchema, detail: Words(MAX_TEXT) })).max(MAX_EVIDENCE),
});

/** The round a reader asks for; absent means the latest. */
export const RoundQuerySchema = z.strictObject({ round: z.number().int().min(1).max(100_000).optional() });
export type RoundQuery = z.infer<typeof RoundQuerySchema>;

export const RoundRoleRowSchema = z.strictObject({
  role: RoundRoleSchema,
  ferret: z.string().min(1),
  lead: z.string().min(1),
  startedAt: z.number().int(),
});
export type RoundRoleRow = z.infer<typeof RoundRoleRowSchema>;

export const VerdictRowSchema = z.strictObject({
  reviewer: z.string().min(1),
  sha: ShaSchema,
  verdict: z.enum(['ready', 'blocked']),
});
export type VerdictRow = z.infer<typeof VerdictRowSchema>;

export const RoundRowSchema = z.strictObject({
  n: z.number().int().min(1),
  headSha: ShaSchema.nullable(),
  state: RoundStateSchema,
  startedAt: z.number().int(),
  endedAt: z.number().int().nullable(),
  /** A round that was missed (a reviewer never came back) costs no round against the cap. */
  missed: z.boolean(),
  /** What the runner recorded when it checkpointed the head (the spec's `Built check` results), as it wrote it. */
  checkpoint: z.unknown().nullable(),
  roles: z.array(RoundRoleRowSchema),
  findings: z.array(FindingSchema),
  verdicts: z.array(VerdictRowSchema),
});
export type RoundRow = z.infer<typeof RoundRowSchema>;

export const IssueRowSchema = z.strictObject({ id: z.string().min(1), firstRound: z.number().int().min(1) });
export type IssueRow = z.infer<typeof IssueRowSchema>;

/** `GET /v1/rounds/:task`: the asked round (the latest by default), every round's number, every issue and every ruling. */
export const RoundsAnswerSchema = z.strictObject({
  task: RoundTaskSchema,
  rounds: z.array(z.number().int().min(1)),
  round: RoundRowSchema.nullable(),
  issues: z.array(IssueRowSchema),
  rulings: z.array(RulingSchema),
});
export type RoundsAnswer = z.infer<typeof RoundsAnswerSchema>;

/**
 * What a submission did: the ids and issues the engine gave each finding, in the order sent. A receipt, never the words: a batch
 * of maximal findings is far more than one answer of the store can carry, and the reviewer sent them and knows them.
 */
export const FindingReceiptSchema = z.strictObject({ id: z.string().min(1), issue: z.string().min(1) });
export type FindingReceipt = z.infer<typeof FindingReceiptSchema>;
export const FindingsAnswerSchema = z.strictObject({
  task: RoundTaskSchema,
  round: z.number().int().min(1),
  findings: z.array(FindingReceiptSchema),
});
export type FindingsAnswer = z.infer<typeof FindingsAnswerSchema>;

export const VerdictAnswerSchema = z.strictObject({
  task: RoundTaskSchema,
  round: z.number().int().min(1),
  verdict: VerdictRowSchema,
});
export type VerdictAnswer = z.infer<typeof VerdictAnswerSchema>;
