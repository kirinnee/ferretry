import { AskRefSchema, CloseReasonSchema, EntryIdSchema } from '@ferretry/core-asks/contract';
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** Approval receipts and renewals are not charges. No prompt or credential is kept here. */
export const SpendDecisionSchema = z
  .strictObject({
    /** The requester is part of the request identity, even when siblings share a board. */
    ferret: z.string().min(1),
    entry: EntryIdSchema,
    attempt: z.number().int().nonnegative(),
    /** `released`: the ferret ended, which lifts every rejection held against it (it names no ask). */
    decision: z.enum(['pending', 'approved', 'declined', 'closed', 'released']),
    /** Owner answer time, not the time the daemon happened to learn it. Absent on legacy records and recovery cancels. */
    answeredAt: z.iso.datetime().optional(),
    /** The board and id returned by raise, which can differ from the requester. */
    ask: AskRefSchema.optional(),
    /** A pending renewal is journaled before raise; its predecessor binds that intent until raise returns. */
    predecessor: AskRefSchema.optional(),
    /** Cancel-only recovery task. A missing receipt (or legacy interrupted flag) requires complete board reconciliation. */
    recovery: z.strictObject({ ask: AskRefSchema.optional(), interrupted: z.literal(true).optional() }).optional(),
    why: z.union([CloseReasonSchema, z.literal('gone'), z.literal('unknown')]).optional(),
  })
  .refine(
    record =>
      record.ask !== undefined ||
      record.decision === 'released' ||
      (record.decision === 'pending' && record.predecessor !== undefined),
    { message: 'a decision names its landed ask; an unraised successor names its predecessor' },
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
