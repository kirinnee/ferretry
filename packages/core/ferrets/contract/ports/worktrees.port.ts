import type {
  CreatedWorktree,
  GuardedWorktreeRemovalRequest,
  ProjectWorktreeRemovalRequest,
  RemovedWorktree,
  RunWorktreeRequest,
  WorktreeRemovalDecision,
} from '../worktrees.ts';
import type { FerretId } from '@ferretry/kernel/contract';
import type { TrashPathsAnswer } from '../trash.ts';

import type {
  TrashAuthorization,
  TrashWorktreeRequest,
  TrashedWorktree,
  WorktreeTrashCandidate,
} from '../worktree-trash.ts';

/** Worktree lifecycle through the same service as the HTTP routes; grants belong to the caller. */
export interface WorktreesApi {
  /** Internal port: HTTP supplies the ferret from its session credential, never a request field. */
  trashPaths?(ferret: FerretId, paths: readonly string[]): Promise<TrashPathsAnswer>;
  /** Managed folders with a proven old ended owner, live or archived; this read never revives a ferret. */
  worktreeTrashCandidates?(): Promise<readonly WorktreeTrashCandidate[]>;
  checkWorktreeTrash?(path: string): Promise<WorktreeRemovalDecision>;
  /** Automatic path only: retains every file for seven days, preserving Git's registration and branch. */
  trashWorktree?(request: TrashWorktreeRequest, authorization: TrashAuthorization): Promise<TrashedWorktree>;
  listTrashed?(): Promise<readonly TrashedWorktree[]>;
  restoreWorktree?(path: string): Promise<void>;
  /** Deletes trash older than seven days in bounded chunks; `authorization` is asked before every delete. */
  purgeTrashed?(authorization: TrashAuthorization): Promise<void>;
  /** Read-only: never settles registry intents or changes a checkout. Missing evidence refuses removal. */
  checkWorktreeRemoval?(path: string, currentWorkingDirectory?: string): Promise<WorktreeRemovalDecision>;
  /**
   * Loops' alone: makes the checkout a task's rounds work in, through the same lock, registry and Git steps as `POST /v1/worktrees`. WHERE it goes
   * is never the caller's: always under this daemon's own managed folder, in the project's `group`. It is removed the way every managed
   * worktree is (Tidy, after the merge); this makes no promise to take it away.
   */
  createRunWorktree?(request: RunWorktreeRequest): Promise<CreatedWorktree>;
  /** Re-proves identity and occupancy through the existing managed/adopted removal path. */
  removeWorktree?(request: GuardedWorktreeRemovalRequest): Promise<RemovedWorktree>;
  /**
   * Projects' alone: removes the checkout of a project being deleted, with the losses the person accepted
   * (`overrides`). Everything else Tidy's guarded removal proves still holds, and the branch is kept.
   */
  removeProjectWorktree?(request: ProjectWorktreeRemovalRequest): Promise<RemovedWorktree>;
}
