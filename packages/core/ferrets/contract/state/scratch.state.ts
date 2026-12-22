import { defineState } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { SCRATCH_TRASH_PHASES } from '../scratch-trash.ts';

/** A device or inode number, as decimal text (a 64-bit number is not a JSON number). */
const Number64 = z.string().regex(/^\d{1,20}$/u);
const Absolute = z.string().min(2).max(4_096).startsWith('/');

/**
 * `state/ferrets/scratch.json`: what Core recorded about Claude Code's scratch folders. `seen` is written WHILE the ferret
 * lives (`s/<id>` is named only by the transcript, so it cannot be proved afterwards), append-only; `trash` is the journal of
 * every unit being moved, held or removed, written BEFORE the rename it describes.
 */
/** The most folders recorded while their ferrets live (a unit's row goes with the unit), and the most journalled at once. */
export const SCRATCH_MAX_SEEN = 10_000;
export const SCRATCH_MAX_TRASH = 2_000;
export const ScratchDocumentSchema = z.strictObject({
  seen: z
    .array(
      z.strictObject({
        ferret: z.string().min(1),
        conversation: z.string().min(1),
        path: Absolute,
        device: Number64,
        inode: Number64,
        seenAt: z.string().datetime(),
      }),
    )
    .max(SCRATCH_MAX_SEEN),
  trash: z
    .array(
      z.strictObject({
        ferret: z.string().min(1),
        conversation: z.string().min(1),
        path: Absolute,
        held: Absolute,
        device: Number64,
        inode: Number64,
        trashedAt: z.string().datetime(),
        endedAt: z.string().datetime(),
        phase: z.enum(SCRATCH_TRASH_PHASES),
      }),
    )
    .max(SCRATCH_MAX_TRASH),
});
export type ScratchDocument = z.infer<typeof ScratchDocumentSchema>;
export const ScratchFile = defineState({
  name: 'scratch',
  path: 'scratch.json',
  store: 'json',
  format: 1,
  maxBytes: 8 * 1024 * 1024, // 10,000 recorded folders and 2,000 journalled ones, each at most ~400 bytes
  schema: ScratchDocumentSchema,
});
