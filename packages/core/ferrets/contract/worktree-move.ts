import { z } from 'zod';

/**
 * The opaque group used by `fy worktree add --project` and the project's move action.
 *
 * KEYED BY THE PROJECT'S ID ALONE, so renaming a project never strands the checkouts filed under the old name.
 */
export function projectGroup(project: { readonly id: string }): string {
  const tag = project.id.replace(/[^a-zA-Z0-9-]/g, '').slice(0, 64);
  return tag === '' || !/^[a-zA-Z0-9]/.test(tag) ? 'project' : tag;
}

/** A read-only offer. Only the daemon chooses a destination and fingerprints the checkout the person reviews. */
export const WorktreeMoveOfferSchema = z.object({
  worktreeId: z.string().min(1),
  destination: z.string().min(1).optional(),
  reviewedIdentity: z
    .string()
    .regex(/^[a-f0-9]{64}$/u)
    .optional(),
  reason: z.string().min(1).optional(),
});
export type WorktreeMoveOffer = z.infer<typeof WorktreeMoveOfferSchema>;

/** No path, force flag or bulk apply is accepted. Each confirmation concerns one daemon-issued offer. */
export const MoveProjectWorktreeRequestSchema = z.strictObject({
  project: z.string().min(1),
  worktreeId: z.string().min(1),
  reviewedIdentity: z.string().regex(/^[a-f0-9]{64}$/u),
});
export type MoveProjectWorktreeRequest = z.infer<typeof MoveProjectWorktreeRequestSchema>;
export const MovedProjectWorktreeSchema = z.object({ from: z.string().min(1), to: z.string().min(1) });
export type MovedProjectWorktree = z.infer<typeof MovedProjectWorktreeSchema>;
