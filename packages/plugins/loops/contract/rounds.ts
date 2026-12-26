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
import { STEP_BACK_DECISIONS } from './round/step-back.ts';

/** The task a round belongs to, as the path names it: `F12` (a leading `&` is the reference sigil and is dropped by the caller). */
export const RoundTaskSchema = CardIdSchema;
export type RoundTask = z.infer<typeof RoundTaskSchema>;

/** Where a round is. The runner (E10) moves it; a reviewer's words are taken only while it is `reviewing`, and the design reviewer's only while it is `designing`. */
export const ROUND_STATES = ['building', 'reviewing', 'judging', 'designing', 'closed'] as const;
export const RoundStateSchema = z.enum(ROUND_STATES);
export type RoundState = z.infer<typeof RoundStateSchema>;

/** The ferrets the engine starts in a round. Only a `reviewer` may submit findings and a verdict; only the `design-reviewer` (step back, once a run) may send a design answer. */
export const ROUND_ROLES = ['builder', 'fixer', 'reviewer', 'verifier', 'design-reviewer'] as const;
export const RoundRoleSchema = z.enum(ROUND_ROLES);
export type RoundRole = z.infer<typeof RoundRoleSchema>;

/** At most this many findings in one round and in one submission: a loop that finds more has a different problem. */
export const MAX_FINDINGS_PER_ROUND = 200;
export const MAX_FINDINGS_PER_SUBMISSION = 25;
/** Bounds on the words, so a page of findings always fits one read of the store. */
const MAX_TEXT = 2000;
const MAX_EVIDENCE = 5;

/**
 * Characters no word may hold, the same set the vault and gate boundaries refuse: C0 except tab and newline, DEL, C1, every format
 * character (bidi controls and zero-width ones, \p{Cf}) and the line and paragraph separators U+2028/2029.
 */
const REFUSED_CHARACTERS = new RegExp('[\\u0000-\\u0008\\u000B-\\u001F\\u007F-\\u009F\\u2028\\u2029\\p{Cf}]', 'u');

/**
 * THE word boundary: every free-text field a reviewer or a ruling sends goes through it. A string with an unpaired surrogate is
 * refused here (a 400 at the schema) because it has no UTF-8 and no canonical JSON: it would reach the request digest and fail
 * there as a server error. The check is on the trimmed text, before any digest.
 */
const Words = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .refine(text => text.isWellFormed(), { message: 'must be well-formed Unicode (no unpaired surrogate)' })
    .refine(text => !REFUSED_CHARACTERS.test(text), {
      message:
        'must not hold a control, bidirectional, zero-width or line-separator character (tab and newline are fine)',
    });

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
  /** The commit the reviewer read: it must still be the round's head when the findings land (a finding is about a commit). */
  sha: ShaSchema,
  findings: z.array(FindingSubmissionSchema).min(1).max(MAX_FINDINGS_PER_SUBMISSION),
});
export type FindingsRequest = z.infer<typeof FindingsRequestSchema>;

/** The id of a finding the engine minted (`fnd-12`): the only way a need is named when it is addressed. */
export const FindingIdSchema = z.string().regex(/^fnd-[1-9][0-9]{0,11}$/u);

/**
 * How a reviewer ADDRESSES an open need on a later visit: it is `resolved` (fixed on the commit it reviewed) or `not-reproduced`
 * (it does not reproduce on that commit). Only this closes a need: a verdict, a push, a round boundary or a new reviewer does not.
 */
export const NEED_OUTCOMES = ['resolved', 'not-reproduced'] as const;
export const NeedOutcomeSchema = z.enum(NEED_OUTCOMES);
export type NeedOutcome = z.infer<typeof NeedOutcomeSchema>;
export const MAX_ADDRESSES = 200;
export const AddressSchema = z.strictObject({ finding: FindingIdSchema, outcome: NeedOutcomeSchema });
export type Address = z.infer<typeof AddressSchema>;

/** A reviewer's verdict about ONE commit: the one it reviewed, which must still be the head when it is sent. */
export const VerdictRequestSchema = z.strictObject({
  verdict: z.enum(['ready', 'blocked']),
  sha: ShaSchema,
  /** The open needs this reviewer addresses on this visit, each by its finding id. */
  addresses: z.array(AddressSchema).max(MAX_ADDRESSES).optional(),
});
export type VerdictRequest = z.infer<typeof VerdictRequestSchema>;

/** What a person ruling may say, bounded so a ruling row always fits one read of the store. */
export const RulingWordsSchema = z.strictObject({
  ruledBy: Words(200),
  reason: Words(MAX_TEXT),
  given: z.array(z.strictObject({ kind: EvidenceKindSchema, detail: Words(MAX_TEXT) })).max(MAX_EVIDENCE),
});

/**
 * `fy round rule`: the lead (or the owner) rules that a disputed NEED does not block. It names the ISSUE (the finding it rules on is
 * the latest raised under it) and says why; the ruling is LOCKED, so the same issue raised again re-opens only with proof no ruling on
 * it has weighed. `given` is the evidence the person ruling was shown, kept with the ruling.
 */
export const RuleRequestSchema = z.strictObject({
  issue: Words(64),
  reason: Words(MAX_TEXT),
  given: z
    .array(z.strictObject({ kind: EvidenceKindSchema, detail: Words(MAX_TEXT) }))
    .max(MAX_EVIDENCE)
    .optional(),
});
export type RuleRequest = z.infer<typeof RuleRequestSchema>;

/**
 * What a reader asks of `GET /v1/rounds/:task`, as the query spells it: the round (absent means the latest) and where to
 * continue each long list. A cursor is what the last answer's `more` said; `end` says a list was already read to its end, so
 * a continuation that wants only the other list gets none of it.
 */
const ROUND_NUMBER = /^[1-9][0-9]{0,5}$/u;
const ROUND_CURSOR = /^(?:0|[1-9][0-9]{0,11}|end)$/u;
export const RoundQuerySchema = z.strictObject({
  round: z.string().regex(ROUND_NUMBER).optional(),
  findingsAfter: z.string().regex(ROUND_CURSOR).optional(),
  rulingsAfter: z.string().regex(ROUND_CURSOR).optional(),
});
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

/** A verdict as stored: it counts for the VISIT of the round it was given on, and for no other. */
export const VerdictAtSchema = VerdictRowSchema.extend({ visit: z.number().int().min(0) });
export type VerdictAt = z.infer<typeof VerdictAtSchema>;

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
  verdicts: z.array(VerdictAtSchema),
});
export type RoundRow = z.infer<typeof RoundRowSchema>;

export const IssueRowSchema = z.strictObject({ id: z.string().min(1), firstRound: z.number().int().min(1) });
export type IssueRow = z.infer<typeof IssueRowSchema>;

/**
 * Where a long list goes on: the cursor to send back as `findingsAfter` / `rulingsAfter`, or `null` when the list ended. Findings
 * and rulings come in pages cut to the bytes the session can carry, so a round of any size can be read to its end.
 */
export const RoundsMoreSchema = z.strictObject({ findings: z.string().nullable(), rulings: z.string().nullable() });
export type RoundsMore = z.infer<typeof RoundsMoreSchema>;

/**
 * `GET /v1/rounds/:task`: the asked round (the latest by default), every round's number and every issue, and ONE PAGE of the
 * round's findings and of the task's rulings: `more` says where each list goes on.
 */
export const RoundsAnswerSchema = z.strictObject({
  task: RoundTaskSchema,
  rounds: z.array(z.number().int().min(1)),
  round: RoundRowSchema.nullable(),
  issues: z.array(IssueRowSchema),
  rulings: z.array(RulingSchema),
  more: RoundsMoreSchema,
  /** Where the work of a PASSED run lives (its branch, whether it is pushed, whether main has it), read from git now; absent when the run did not pass or git said nothing. */
  placed: z.string().min(1).optional(),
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

/**
 * THE DESIGN REVIEWER'S ANSWER (step back after round 3, `round/step-back.ts`): `patch` keeps the approach, `redesign` rebuilds it,
 * and `invariant` is the ONE rule the next fixer enforces and every later reviewer checks. It is read at this boundary, so an answer
 * that does not parse is refused here and the round is missed by the runner when no other one comes.
 */
export const DesignRequestSchema = z.strictObject({
  decision: z.enum(STEP_BACK_DECISIONS),
  invariant: Words(500),
  why: Words(MAX_TEXT),
});
export type DesignRequest = z.infer<typeof DesignRequestSchema>;

export const DesignAnswerSchema = z.strictObject({
  task: RoundTaskSchema,
  round: z.number().int().min(1),
  decision: z.enum(STEP_BACK_DECISIONS),
  invariant: z.string().min(1),
});
export type DesignAnswer = z.infer<typeof DesignAnswerSchema>;
