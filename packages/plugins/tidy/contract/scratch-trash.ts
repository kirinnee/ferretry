import { z } from 'zod';

const identity = z.strictObject({ device: z.string().regex(/^\d{1,20}$/u), inode: z.string().regex(/^\d{1,20}$/u) });

/** A current move journal; an unrecorded trash folder never authorizes deletion. */
export const ScratchTrashRecordSchema = z.strictObject({
  batch: z.string().regex(/^\d{13}-[a-f0-9]{32}$/u),
  createdAt: z.number().int().nonnegative(),
  retainedAt: z.number().int().nonnegative().nullable(),
  phase: z.enum(['moving', 'held', 'purging']),
  relative: z.string().min(1).max(4096),
  owner: z.string().min(1),
  kind: z.enum(['file', 'directory', 'symlink']),
  source: identity,
  container: identity,
  bytes: z.number().int().nonnegative(),
});
export type ScratchTrashRecord = z.infer<typeof ScratchTrashRecordSchema>;
