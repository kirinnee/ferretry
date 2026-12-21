import { z } from 'zod';
import { GuardedWorktreeRemovalRequestSchema } from './worktrees.ts';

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
