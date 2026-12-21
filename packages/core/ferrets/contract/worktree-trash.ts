import { z } from 'zod';
import { GuardedWorktreeRemovalRequestSchema } from './worktrees.ts';

/**
 * The caller's own "may this still happen?", asked by Core at the point of action: right after the queue admits the act,
 * immediately before the rename, and before each purge chunk. Anything but a clear `true` (false, a throw) means no act.
 */
export type TrashAuthorization = () => Promise<boolean>;
export const TrashWorktreeRequestSchema = GuardedWorktreeRemovalRequestSchema;
export type TrashWorktreeRequest = z.infer<typeof TrashWorktreeRequestSchema>;
export const TrashedWorktreeSchema = z.strictObject({
  path: z.string().min(1),
  branch: z.string().min(1),
  trashedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  phase: z.enum(['moving', 'held', 'restoring', 'purging']),
});
export type TrashedWorktree = z.infer<typeof TrashedWorktreeSchema>;
export const TrashedWorktreesSchema = z.array(TrashedWorktreeSchema);
export const RestoreWorktreeRequestSchema = z.strictObject({ path: z.string().min(1) });
export interface WorktreeTrashCandidate {
  readonly path: string;
  readonly owner: string;
  readonly endedAt: string;
}
