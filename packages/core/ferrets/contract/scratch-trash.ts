import { z } from 'zod';

/**
 * Claude Code's per-conversation scratch folders (`/tmp/claude-<uid>/<slug>/<uuid>` and `/tmp/claude-<uid>/s/<12 digits>`),
 * kept by Core for a finished ferret and then removed. The act is the worktree trash's (phases, `TrashAuthorization`, journal
 * before every move, identity-bound removal); this is only its candidate, request and view. Contract: docs/scratch-cleanup.md.
 */
export interface ScratchTrashCandidate {
  /** The unit's own folder, as Claude made it. */
  readonly path: string;
  /** The ferret Core proved owns it. */
  readonly owner: string;
  /** When that ferret ended. */
  readonly endedAt: string;
}
export const ScratchTrashRequestSchema = z.strictObject({
  path: z.string().min(1),
  owner: z.string().min(1),
  endedAt: z.string().datetime(),
});
export type ScratchTrashRequest = z.infer<typeof ScratchTrashRequestSchema>;
export const SCRATCH_TRASH_PHASES = ['moving', 'held', 'restoring', 'purge-pending', 'purging'] as const;
export const TrashedScratchSchema = z.strictObject({
  path: z.string().min(1),
  owner: z.string().min(1),
  trashedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  phase: z.enum(SCRATCH_TRASH_PHASES),
});
export type TrashedScratch = z.infer<typeof TrashedScratchSchema>;
