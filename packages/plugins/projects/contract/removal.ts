import { z } from 'zod';
import { ProjectInfoSchema, ProjectRefSchema } from './wire.ts';

/**
 * Deleting a project removes its worktrees (a worktree belongs to the project it was made for), and shows what would be lost
 * first. The folder the project was registered at, and every main checkout in it, are never deleted.
 *
 * A worktree is named by its absolute path: that is what Git and Ferrets call it, and what `accept` repeats.
 */

/** The kinds of uncommitted work a worktree can hold, in the words Ferrets' own check uses. */
export const DIRTY_KINDS = ['staged', 'unstaged', 'untracked', 'ignored', 'conflicted', 'submodule'] as const;
export type DirtyKind = (typeof DIRTY_KINDS)[number];

const Text = z.string().min(1);

/** One worktree the project would lose, or the reason it stays. */
export const RemovalWorktreeSchema = z.strictObject({
  /** The worktree's absolute path: the id `accept` names. */
  id: Text,
  /** The repository it belongs to: its folder inside the project, or the repository's own folder name. */
  repo: Text,
  branch: Text.optional(),
  /** `none`: made by hand. Ferretry holds no record of it, so it is left where it is. */
  tracked: z.enum(['managed', 'adopted', 'none']),
  /** `remove`: this delete takes it. `leave`: it stays, and `reason` says why. */
  fate: z.enum(['remove', 'leave']),
  reason: Text.optional(),
  unpushed: z.strictObject({
    /** `some`: commits no fetched remote branch holds. `unknown`: Git could not say, which counts as some. */
    state: z.enum(['none', 'some', 'unknown']),
    /** How many commits are ahead of the upstream, when Git named one. */
    commits: z.number().int().min(1).optional(),
    upstream: Text.optional(),
  }),
  /** Whether the branch has an upstream on a remote, as of the last fetch (nothing here fetches). */
  remoteBranch: z.enum(['yes', 'no', 'unknown']),
  dirty: z.array(z.enum(DIRTY_KINDS)),
  /** The ferrets standing in it right now. A live one stops the delete. */
  ferrets: z.array(z.strictObject({ id: Text, name: Text })),
  /** Anything else that stops the removal and that nothing the person ticks clears (a live terminal, a lock). */
  stoppedBy: z.array(Text),
});
export type RemovalWorktree = z.infer<typeof RemovalWorktreeSchema>;

/** `GET /v1/projects/:id/removal`: everything deleting the project would do to its worktrees. */
export const ProjectRemovalPreviewSchema = z.strictObject({
  project: ProjectRefSchema,
  /** The project's own folder: shown so the person sees it stays. */
  folder: Text,
  worktrees: z.array(RemovalWorktreeSchema),
  /** Repositories Git could not be read for. A delete that removes worktrees refuses while there are any. */
  unreadable: z.array(Text),
  /** The listing stopped at a bound: there may be more worktrees than shown. */
  truncated: z.boolean(),
});
export type ProjectRemovalPreview = z.infer<typeof ProjectRemovalPreviewSchema>;

/** The losses the person ticked, by worktree id. Only a ticked worktree gets an override. */
export const AcceptedLossesSchema = z.strictObject({
  unpushed: z.array(Text).max(500).default([]),
  dirty: z.array(Text).max(500).default([]),
});
export type AcceptedLosses = z.infer<typeof AcceptedLossesSchema>;

/**
 * `DELETE /v1/projects/:id`. `keep` forgets the project and touches no worktree. `remove` takes the project's worktrees
 * first and the record last. A call with no body is `keep`: it can destroy nothing.
 */
export const RemoveProjectRequestSchema = z.strictObject({
  worktrees: z.enum(['remove', 'keep']),
  accept: AcceptedLossesSchema.optional(),
});
export type RemoveProjectRequest = z.infer<typeof RemoveProjectRequestSchema>;

/** What the delete did: the record it removed, the worktrees that went and the ones left where they were. */
export const RemoveProjectAnswerSchema = z.strictObject({
  project: ProjectInfoSchema,
  removed: z.array(Text),
  left: z.array(z.strictObject({ id: Text, reason: Text })),
});
export type RemoveProjectAnswer = z.infer<typeof RemoveProjectAnswerSchema>;

/** Why a delete that removes worktrees was refused. The record is kept in every case. */
export const REMOVAL_REFUSAL_CODES = [
  'worktree_ferret_live',
  'worktree_loss_unaccepted',
  'worktree_stopped',
  'worktrees_unreadable',
  'worktrees_unavailable',
  'worktree_removal_partial',
] as const;
export type RemovalRefusalCode = (typeof REMOVAL_REFUSAL_CODES)[number];

/** The body a refused delete carries beside its sentence, so a screen can name each worktree without parsing prose. */
export const RemovalRefusalBodySchema = z.strictObject({
  removed: z.array(Text),
  /** The worktrees the refusal is about (or, after a partial failure, the ones that did not go). */
  worktrees: z.array(Text),
});
export type RemovalRefusalBody = z.infer<typeof RemovalRefusalBodySchema>;
