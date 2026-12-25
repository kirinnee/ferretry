/**
 * THE THREE ANSWER ROUTES OF THE REBUILD LOOP: what the dampener, the checkpointer and the redesign check send. They are spread into
 * `LoopsEndpoints`, so the daemon serves them and `fy` calls them from one row each. The shapes of the answers are `rebuild/`'s.
 */
import { endpoint, MAX_REQUEST_BODY_BYTES, MAX_TEXT_BODY_BYTES } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { CheckpointRequestSchema, RedesignRequestSchema, WeighRequestSchema } from './rebuild/index.ts';
import { RoundTaskSchema } from './rounds.ts';

/** What an answer did: the round it counts for, and whether it was the answer already held (a retry). */
export const AnswerReceiptSchema = z.strictObject({
  task: RoundTaskSchema,
  round: z.number().int().min(1),
  same: z.boolean(),
});
export type AnswerReceipt = z.infer<typeof AnswerReceiptSchema>;

const task = { task: 'task id' };

export const rebuildEndpoints = {
  /** A weighing holds up to 200 places of 600+ characters each: past the text bound, so this row keeps the transport's. */
  weigh: endpoint('POST /v1/rounds/:task/weigh', {
    request: WeighRequestSchema,
    maxBytes: MAX_REQUEST_BODY_BYTES,
    response: AnswerReceiptSchema,
    names: task,
  }),
  checkpoint: endpoint('POST /v1/rounds/:task/checkpoint', {
    request: CheckpointRequestSchema,
    maxBytes: MAX_TEXT_BODY_BYTES,
    response: AnswerReceiptSchema,
    names: task,
  }),
  redesign: endpoint('POST /v1/rounds/:task/redesign', {
    request: RedesignRequestSchema,
    maxBytes: MAX_TEXT_BODY_BYTES,
    response: AnswerReceiptSchema,
    names: task,
  }),
} as const;
