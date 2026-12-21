import { AnswerIdSchema, AskIdSchema } from '@ferretry/core-asks/contract/v2';
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** Approval receipts and renewals are not charges. No prompt or credential is kept here. */
export const SpendDecisionSchema = z
  .strictObject({
    /** The requester is part of the request identity, even when siblings share a board. */
    ferret: z.string().min(1),
    entry: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,150}$/u),
    attempt: z.number().int().nonnegative(),
    /** `released`: the ferret ended, which lifts every rejection held against it (it names no ask). */
    /** `ignored`: an owner answer this ledger holds no live pending request for, so it will never be applied (it names `ferret: '-'`). */
    decision: z.enum(['pending', 'approved', 'declined', 'closed', 'released', 'cursor', 'ignored']),
    /** Owner answer time, including recovery cancellations read from the resolved board item. */
    answeredAt: z.iso.datetime().optional(),
    /** Durable owner order, or a conservative machine-order barrier when cancellation metadata is absent. */
    answerSequence: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    /** Legacy observation time; retained for journal compatibility, never proof of owner order. */
    learnedAt: z.iso.datetime().optional(),
    /** The board and id returned by raise, which can differ from the requester; absent until raise returns. */
    ask: AskIdSchema.optional(),
    /** A pending renewal is journaled before raise; its predecessor binds that intent until raise returns. */
    predecessor: AskIdSchema.optional(),
    /** Cancel-only recovery task. A missing receipt requires complete board reconciliation. */
    recovery: z.strictObject({ ask: AskIdSchema.optional() }).optional(),
    /** The owner answer this record learned: each answer is applied once, by this id. */
    answerId: AnswerIdSchema.optional(),
    /** `cursor`: the answers feed is read up to here (an answer cursor); it names no ask and no ferret's request. */
    cursor: z.string().min(1).optional(),
    why: z
      .enum([
        'withdrawn',
        'superseded',
        'source-gone',
        'expired',
        'dismissed',
        'approved',
        'refused',
        'changes-asked',
        'not-now',
        'answered',
        'gone',
        'unknown',
      ])
      .optional(),
  })
  .refine(
    record =>
      record.ask !== undefined ||
      record.decision === 'released' ||
      record.decision === 'cursor' ||
      record.decision === 'pending',
    {
      message: 'a final decision names its landed ask; a pending obligation can precede raise',
    },
  );
export type SpendDecision = z.infer<typeof SpendDecisionSchema>;

export const SPEND_DECISIONS = defineState({
  name: 'spend-decisions',
  path: 'spend-decisions.jsonl',
  store: 'jsonl',
  format: 1,
  schema: SpendDecisionSchema,
  mode: 0o600,
});
