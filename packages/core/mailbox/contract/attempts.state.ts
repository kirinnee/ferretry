import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

const CHANNELS = ['typed', 'mcp-channel', 'codex-queue', 'app-server', 'acp', 'stream-json'] as const;
const PHASES = ['prepared', 'handed', 'acked', 'refused', 'unknown', 'proven', 'unconfirmed'] as const;

/** One line of the attempt ledger: a whole send as it stood after one move. The last line of a send wins. */
const SendEntrySchema = z.object({
  sendId: z.string().min(1),
  projectionPending: z.literal(true).optional(),
  text: z.string().optional(),
  matchWords: z.string().optional(),
  words: z.string().optional(),
  discardedRecords: z.array(z.string()).readonly().optional(),
  order: z.array(z.enum(CHANNELS)).readonly(),
  attempts: z
    .array(
      z.object({
        n: z.number().int().positive(),
        channel: z.enum(CHANNELS),
        typedText: z.string().optional(),
        typedWords: z.string().optional(),
        key: z.string().optional(),
        phase: z.enum(PHASES),
        at: InstantSchema,
        reason: z.string().optional(),
        recordId: z.string().optional(),
        handedOrder: z.number().int().positive().optional(),
        ackedOrder: z.number().int().positive().optional(),
        processId: z.string().optional(),
        processIdentity: z.string().optional(),
        handedAt: InstantSchema.optional(),
        idleFences: z
          .array(z.object({ processIdentity: z.string(), at: InstantSchema }))
          .readonly()
          .optional(),
        sourceDrained: z.literal(true).optional(),
        sourceClosedAfter: z.number().finite().optional(),
        orderedTyped: z.boolean().optional(),
        execution: z.object({ started: z.literal(true) }).optional(),
      }),
    )
    .readonly(),
});

const BufferedProofSchema = z.object({
  key: z.string(),
  recordId: z.string(),
  via: z.enum(['transcript', 'protocol-echo']),
  seenOrder: z.number().int().nonnegative().optional(),
  words: z.string().optional(),
  processId: z.string().optional(),
  position: z.number().optional(),
  processIdentity: z.string().optional(),
  at: InstantSchema.optional(),
});

/** A group is one line: a torn append can lose the whole decision, never just one member's proof. */
const AttemptLineSchema = z.union([
  SendEntrySchema,
  z.object({
    entries: z.array(SendEntrySchema).readonly(),
    wordsUntrusted: z.number().int().positive().nullable().optional(),
    wordBarrier: z.object({ processIdentity: z.string().optional(), at: InstantSchema }).nullable().optional(),
    proofGapUntil: InstantSchema.nullable().optional(),
    sourceGapThrough: z.number().int().nonnegative().optional(),
    /** Only compaction writes the snapshot; live proof writes are deltas. */
    proofs: z.array(BufferedProofSchema).readonly().optional(),
    addProofs: z.array(BufferedProofSchema).readonly().optional(),
    removeProofs: z.array(z.string()).readonly().optional(),
    consumedRecords: z.array(z.string()).readonly().optional(),
  }),
]);

export type AttemptLine = z.infer<typeof AttemptLineSchema>;

/**
 * One ferret's attempt file (`state/mailbox/<ferret>/attempts.jsonl`, `0600`): one JSON line per move, written before the move is
 * believed (S-2). A torn or foreign line is skipped on read, so a crash can only lose the move being written. The ledger
 * rewrites the file from the live sends when it has grown far past them.
 */
export const AttemptsFile = defineState({
  name: 'attempts',
  path: '*/attempts.jsonl',
  store: 'jsonl',
  format: 1,
  schema: AttemptLineSchema,
  mode: 0o600,
  onDamaged: { narrower: 'a damaged attempt file disables Tail admission and purge only for this ferret' },
});
