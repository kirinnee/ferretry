import { CloseReasonSchema, EntryIdSchema } from '@ferretry/core-asks/contract';
import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';

/** Approval receipts and renewals are not charges. No prompt or credential is kept here. */
export const SpendDecisionSchema = z.strictObject({
  ferret: z.string().min(1),
  entry: EntryIdSchema,
  attempt: z.number().int().nonnegative(),
  decision: z.enum(['pending', 'approved', 'declined', 'closed']),
  why: z.union([CloseReasonSchema, z.literal('gone'), z.literal('unknown')]).optional(),
});
export type SpendDecision = z.infer<typeof SpendDecisionSchema>;

export const SPEND_DECISIONS = defineState({
  name: 'spend-decisions',
  path: 'spend-decisions.jsonl',
  store: 'jsonl',
  format: 1,
  schema: SpendDecisionSchema,
  mode: 0o600,
});
