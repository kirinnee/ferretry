import path from 'node:path';
import { ApiError } from '@ferretry/kernel/contract';
import type { FerretsApi, TrashAuthorization, WorktreeRemovalDecision } from '@ferretry/core-ferrets/contract';
import type { ProjectId, ProjectInfo, ProjectsApi } from '@ferretry/plugin-projects/contract';
import { BranchPullResultSchema, type PullsApi } from '@ferretry/plugin-pulls/contract';
import type {
  TidyWorktreeRemoveRequest,
  TidyWorktreeRemoveResult,
  TidyWorktreeRow,
  TidyWorktrees,
} from '../../../contract/index.ts';
import { worktreeVerdict } from './verdict.ts';

interface WorktreeNeeds {
  readonly ferrets: Pick<
    FerretsApi,
    | 'repoWorktrees'
    | 'checkWorktreeRemoval'
    | 'removeWorktree'
    | 'checkWorktreeTrash'
    | 'trashWorktree'
    | 'managedWorktrees'
  >;
  readonly projects: () => (Pick<ProjectsApi, 'find'> & Partial<Pick<ProjectsApi, 'list'>>) | undefined;
  readonly pulls: () => Pick<PullsApi, 'branchPulls'> | undefined;
}

/** Saved project repositories only. U3 authorizes and proves each common directory before reading Git. */
function repositories(project: ProjectInfo) {
  const repos = (project.repos ?? []).map(repo => ({
    path: repo.path,
    commonDirectory:
      repo.path === '.' && project.git !== undefined
        ? project.git.commonDirectory
        : path.join(project.path, repo.path, '.git'),
    remote: repo.remote,
  }));
  if (project.git !== undefined && !repos.some(repo => repo.path === '.'))
    repos.unshift({ path: '.', commonDirectory: project.git.commonDirectory, remote: undefined });
  return repos;
}

const repoRef = (remote: string | undefined) => {
  const match = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u.exec(remote ?? '');
  return match === null ? undefined : { owner: match[1]!, name: match[2]! };
};

/** No cache, fetch, registry writes or deletion of its own. Every apply repeats all evidence for that path. */
export class TidyWorktreesService {
  constructor(private readonly needs: WorktreeNeeds) {}

  async list(projectId: ProjectId, cwd?: string, only?: string, automaticTrash = false): Promise<TidyWorktrees> {
    const projects = this.needs.projects();
    const listRepo = this.needs.ferrets.repoWorktrees;
    if (projects === undefined || listRepo === undefined)
      throw new ApiError(503, 'Projects or worktree listing is unavailable', 'unavailable');
    const project = await projects.find(projectId);
    if (project === undefined) throw new ApiError(404, 'This project is not registered', 'not_found');
    const rows: TidyWorktreeRow[] = [];
    const unavailable: TidyWorktrees['unavailable'] = [];
    let truncated = false;
    for (const repo of repositories(project)) {
      try {
        // A named checkout asks Core for that one row's live state, never the whole repository's.
        const listing = await listRepo(repo.commonDirectory, only);
        truncated ||= listing.truncated;
        const selected = listing.worktrees.filter(row => only === undefined || row.path === only);
        const branches = [
          ...new Set(selected.flatMap(row => (row.live.branch === undefined ? [] : [row.live.branch]))),
        ];
        const ref = repoRef(repo.remote);
        // U5 owns the read budget, ETags and the 25-branch bound. Do not split it into extra requests.
        const pulls = this.needs.pulls();
        const answers =
          ref === undefined || pulls === undefined || branches.length === 0
            ? []
            : await pulls.branchPulls(projectId, ref, branches).catch(() => []);
        for (const worktree of selected) {
          if (rows.length === 500) {
            truncated = true;
            break;
          }
          const matches = answers.filter(answer => answer.branch === worktree.live.branch);
          const pull = matches.length === 1 ? BranchPullResultSchema.safeParse(matches[0]).data : undefined;
          let removal: WorktreeRemovalDecision | undefined;
          if (!worktree.main && !worktree.bare && !worktree.live.detached && worktree.tracked !== 'none')
            removal = automaticTrash
              ? await this.needs.ferrets.checkWorktreeTrash!(worktree.path).catch(() => undefined)
              : await this.needs.ferrets.checkWorktreeRemoval?.(worktree.path, cwd).catch(() => undefined);
          rows.push({
            commonDirectory: listing.commonDirectory,
            repository: repo.path,
            worktree,
            ...(pull === undefined ? {} : { pull }),
            verdict: worktreeVerdict(worktree, pull, removal, automaticTrash),
          });
        }
      } catch {
        unavailable.push({ commonDirectory: repo.commonDirectory, reason: 'This repository could not be read safely' });
      }
    }
    return { project: projectId, rows, unavailable, truncated };
  }

  /** Whether what a trash verdict reads is live (Projects and Pulls); Warden purges the existing trash only then. */
  ready(): boolean {
    return this.needs.projects() !== undefined && this.needs.pulls() !== undefined;
  }

  async trashMergedWorktree(
    target: string,
    authorization: TrashAuthorization,
  ): Promise<{ readonly trashed: boolean; readonly reason: string }> {
    const keep = (reason: string) => ({ trashed: false, reason });
    const projects = this.needs.projects();
    if (projects === undefined) return keep('Projects is unavailable');
    try {
      const [registry, known] = await Promise.all([this.needs.ferrets.managedWorktrees!(), projects.list!()]);
      const owned = registry.filter(
        row => row.path === target && row.removedAt === undefined && row.unresolved === undefined,
      );
      if (owned.length !== 1) return keep('The recorded worktree is missing or ambiguous');
      const matches = known.filter(project =>
        repositories(project).some(repo => repo.commonDirectory === owned[0]!.commonDirectory),
      );
      if (matches.length !== 1) return keep('The worktree does not belong to exactly one registered project');
      const fresh = await this.list(matches[0]!.id, undefined, target, true);
      if (fresh.truncated || fresh.unavailable.length > 0)
        return keep('The complete repository evidence could not be read');
      const rows = fresh.rows.filter(row => row.worktree.path === target);
      const row = rows.length === 1 ? rows[0] : undefined;
      const identity = row?.verdict.reviewedIdentity;
      if (!row?.verdict.removable || identity === undefined)
        return keep(row?.verdict.reason ?? 'The worktree is unavailable');
      // The verdict above can take a while: ask again before handing the folder over (Core asks it again at its own steps).
      if ((await authorization.confirm().catch(() => false)) !== true)
        return keep('No longer authorized; the folder is kept');
      await this.needs.ferrets.trashWorktree!(
        {
          path: target,
          expectedHead: identity.head,
          expectedIdentity: identity,
        },
        authorization,
      );
      return { trashed: true, reason: row.verdict.reason };
    } catch {
      return keep('Trash was refused; the folder and its record are kept');
    }
  }

  async remove(
    project: ProjectId,
    worktrees: TidyWorktreeRemoveRequest['worktrees'],
    cwd?: string,
  ): Promise<TidyWorktreeRemoveResult> {
    const removed: TidyWorktreeRemoveResult['removed'] = [];
    const skipped: TidyWorktreeRemoveResult['skipped'] = [];
    const unique = new Map(worktrees.map(row => [row.path, row]));
    for (const { path: target, identity } of unique.values()) {
      try {
        const fresh = await this.list(project, cwd, target);
        const matches = fresh.rows.filter(row => row.worktree.path === target);
        const row = matches.length === 1 ? matches[0] : undefined;
        if (row === undefined || !row.verdict.removable || this.needs.ferrets.removeWorktree === undefined) {
          skipped.push({
            path: target,
            reason: row?.verdict.reason ?? 'The worktree is not available for this project',
          });
          continue;
        }
        const current = row.verdict.reviewedIdentity;
        if (
          current === undefined ||
          current.recordId !== identity.recordId ||
          current.branchRef !== identity.branchRef ||
          current.checkout !== identity.checkout ||
          current.head !== identity.head
        ) {
          skipped.push({ path: target, reason: 'The reviewed worktree changed; refresh and review it again' });
          continue;
        }
        removed.push(
          await this.needs.ferrets.removeWorktree({
            path: target,
            expectedHead: identity.head,
            expectedIdentity: identity,
            ...(cwd === undefined ? {} : { currentWorkingDirectory: cwd }),
          }),
        );
      } catch {
        skipped.push({ path: target, reason: 'Removal was refused; refresh to see the current safety checks' });
      }
    }
    return { removed, skipped };
  }
}
