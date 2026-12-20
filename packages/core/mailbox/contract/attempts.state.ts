import { defineState } from '@ferretry/kernel/contract';
import { InstantSchema } from '@ferretry/std';
import { z } from 'zod';

const CHANNELS = ['typed', 'mcp-channel', 'codex-queue', 'app-server', 'acp', 'stream-json'] as const;
const PHASES = ['prepared', 'handed', 'acked', 'refused', 'unknown', 'proven', 'unconfirmed'] as const;

/** One line of the attempt ledger: a whole send as it stood after one move. The last line of a send wins. */
const SendEntrySchema = z.object({
  sendId: z.string().min(1),
  text: z.string().optional(),
  words: z.string().optional(),
  discardedRecords: z.array(z.string()).optional(),
  order: z.array(z.enum(CHANNELS)),
  attempts: z.array(
    z.object({
      n: z.number().int().positive(),
      channel: z.enum(CHANNELS),
      key: z.string().optional(),
      phase: z.enum(PHASES),
      at: InstantSchema,
      reason: z.string().optional(),
      recordId: z.string().optional(),
      handedOrder: z.number().int().positive().optional(),
      ackedOrder: z.number().int().positive().optional(),
      processId: z.string().optional(),
      orderedTyped: z.boolean().optional(),
    }),
  ),
});

/** A group is one line: a torn append can lose the whole decision, never just one member's proof. */
const AttemptLineSchema = z.union([
  SendEntrySchema,
  z.object({
    entries: z.array(SendEntrySchema),
    wordsUntrusted: z.number().int().positive().nullable().optional(),
    proofs: z
      .array(
        z.object({
          key: z.string(),
          recordId: z.string(),
          via: z.enum(['transcript', 'protocol-echo']),
          seenOrder: z.number().int().nonnegative().optional(),
        }),
      )
      .optional(),
  }),
]);

/**
 * The attempt ledger's file (`state/mailbox/attempts.jsonl`, `0600`): one JSON line per move, written before the move is
 * believed (S-2). A torn or foreign line is skipped on read, so a crash can only lose the move being written. The ledger
 * rewrites the file from the live sends when it has grown far past them.
 */
export const AttemptsFile = defineState({
  name: 'attempts',
  path: 'attempts.jsonl',
  store: 'jsonl',
  format: 1,
  schema: AttemptLineSchema,
  mode: 0o600,
});
