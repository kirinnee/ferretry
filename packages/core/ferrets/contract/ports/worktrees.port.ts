import type {
  GuardedWorktreeRemovalRequest,
  ProjectWorktreeRemovalRequest,
  RemovedWorktree,
  WorktreeRemovalDecision,
} from '../worktrees.ts';

/** Worktree lifecycle through the same service as the HTTP routes; grants belong to the caller. */
export interface WorktreesApi {
  /** Tidy alone: holds the existing start/rename lease for scratch moves and bounded purge chunks. */
  withFolderLease?(path: string, move: () => Promise<void>): Promise<void>;
  /** Read-only: never settles registry intents or changes a checkout. Missing evidence refuses removal. */
  checkWorktreeRemoval?(path: string, currentWorkingDirectory?: string): Promise<WorktreeRemovalDecision>;
  /** Re-proves identity and occupancy through the existing managed/adopted removal path. */
  removeWorktree?(request: GuardedWorktreeRemovalRequest): Promise<RemovedWorktree>;
  /**
   * Projects' alone: removes the checkout of a project being deleted, with the losses the person accepted
   * (`overrides`). Everything else Tidy's guarded removal proves still holds, and the branch is kept.
   */
  removeProjectWorktree?(request: ProjectWorktreeRemovalRequest): Promise<RemovedWorktree>;
}
