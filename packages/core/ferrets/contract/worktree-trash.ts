import { z } from 'zod';
import { GuardedWorktreeRemovalRequestSchema } from './worktrees.ts';

/**
 * The caller's own "may this still happen?", asked by Core at the point of action. Anything but a clear `true` (false, a
 * throw) means no act, and the act stops where it is.
 */
export interface TrashAuthorization {
  /** Reads afresh what permits the act. Asked after the queue admits it, with every occupancy proof and before each purge folder. */
  confirm(): Promise<boolean>;
  /**
   * The same question from memory, SYNCHRONOUS: the last thing before each rename, unlink and rmdir, with nothing awaited
   * in between. It may only say yes after a `confirm` that did.
   */
  authorized(): boolean;
}
export const TrashWorktreeRequestSchema = GuardedWorktreeRemovalRequestSchema;
export type TrashWorktreeRequest = z.infer<typeof TrashWorktreeRequestSchema>;
export const TrashedWorktreeSchema = z.strictObject({
  path: z.string().min(1),
  branch: z.string().min(1),
  trashedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  phase: z.enum(['moving', 'held', 'restoring', 'purge-pending', 'purging']),
});
export type TrashedWorktree = z.infer<typeof TrashedWorktreeSchema>;
export const TrashedWorktreesSchema = z.array(TrashedWorktreeSchema);
export const RestoreWorktreeRequestSchema = z.strictObject({ path: z.string().min(1) });
export interface WorktreeTrashCandidate {
  readonly path: string;
  readonly owner: string;
  readonly endedAt: string;
}
