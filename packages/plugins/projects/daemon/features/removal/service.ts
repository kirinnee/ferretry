import path from 'node:path';
import type { FerretsApi, RepoWorktreeRow, WorktreeRemovalDecision } from '@ferretry/core-ferrets/contract';
import { projectGroup } from '@ferretry/core-ferrets/contract';
import { ApiError } from '@ferretry/kernel/contract';
import {
  type DirtyKind,
  type ProjectId,
  type ProjectInfo,
  type ProjectRemovalPreview,
  type RemovalRefusalBody,
  type RemovalRefusalCode,
  type RemovalWorktree,
  type RemoveProjectAnswer,
  type RemoveProjectRequest,
  projectCommonDirectories,
  repoCommonDirectories,
} from '../../../contract/index.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';

/** What deleting a project asks of Ferrets: list a repository's worktrees, prove one may go, and remove it. */
export type RemovalFerrets = Pick<
  FerretsApi,
  'repoWorktrees' | 'checkWorktreeRemoval' | 'removeProjectWorktree' | 'managedWorktrees' | 'get'
>;

export interface RemovalDeps {
  readonly registry: Pick<ProjectRegistry, 'find' | 'list' | 'remove'>;
  /** Ferrets, or nothing while it is not bound. */
  readonly ferrets: () => RemovalFerrets | undefined;
}

/** Ferrets' blocker codes for uncommitted work, and the word each is shown as. */
const DIRTY_BY_CODE: Readonly<Record<string, DirtyKind>> = {
  staged_changes: 'staged',
  unstaged_changes: 'unstaged',
  untracked_content: 'untracked',
  ignored_content: 'ignored',
  conflicted_worktree: 'conflicted',
  dirty_submodule: 'submodule',
};

const refuse = (status: number, code: RemovalRefusalCode, message: string, body?: RemovalRefusalBody): ApiError =>
  new ApiError(status, message, code, undefined, body);

const resolved = (value: string): string => path.resolve(value);

/** The repositories a project holds, by git common directory: the saved scan plus the folder's own repository. */
function repositories(
  project: ProjectInfo,
): readonly { readonly repo: string; readonly folder: string; readonly commonDirectory: string }[] {
  // One entry per git directory a row really has (every clone and linked work tree it records), so a checkout of ANY of them is the row's.
  const found = (project.repos ?? []).flatMap(repo =>
    [
      ...(repo.path === '.' && project.git !== undefined ? [project.git.commonDirectory] : []),
      ...repoCommonDirectories(project.path, repo),
    ].map(commonDirectory => ({ repo: repo.path, folder: path.join(project.path, repo.path), commonDirectory })),
  );
  if (project.git !== undefined && !found.some(repo => repo.repo === '.'))
    found.unshift({ repo: '.', folder: project.path, commonDirectory: project.git.commonDirectory });
  return found;
}

/** Whether Ferretry filed this checkout under the project's own worktree folder (`<root>-worktrees/<group>/<repo>/<branch>`). */
const filedUnderGroup = (worktreePath: string, group: string): boolean => {
  const repoFolder = path.dirname(worktreePath);
  const groupFolder = path.dirname(repoFolder);
  return path.basename(groupFolder) === group && path.basename(path.dirname(groupFolder)).endsWith('-worktrees');
};

const isInside = (child: string, parent: string): boolean => {
  const relative = path.relative(resolved(parent), resolved(child));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

const sentenceList = (items: readonly string[]): string => items.join('; ');

/**
 * Deleting a project, worktrees first.
 *
 * THE RECORD GOES LAST. Tidy and every listing find a project's worktrees through its record, so a delete that took the
 * record first would leave worktrees nobody can list, check or remove. A refusal or a failure part-way therefore keeps the
 * record, and a retry starts again from what is on disk now (a worktree already gone is not listed, so it is not asked for).
 *
 * THE PROJECT'S OWN FOLDER NEVER GOES. Main checkouts are never listed for removal, and a worktree that is, or holds, the
 * folder the project was registered at is left where it is and said so.
 */
export class ProjectRemoval {
  constructor(private readonly deps: RemovalDeps) {}

  /** What deleting the project would do to its worktrees. Reads only; absent when no such project. */
  async preview(id: ProjectId): Promise<ProjectRemovalPreview | undefined> {
    const project = await this.deps.registry.find(id);
    if (project === undefined) return undefined;
    return await this.#preview(project);
  }

  /** `removed` hears each worktree that went (the audit line); a failure in it never undoes a removal. */
  async remove(
    id: ProjectId,
    request: RemoveProjectRequest,
    removed: (worktree: string) => Promise<void> = async () => undefined,
  ): Promise<RemoveProjectAnswer> {
    const project = await this.deps.registry.find(id);
    if (project === undefined) throw new ApiError(404, `no project ${id}`, 'not-found');
    if (request.worktrees === 'keep') return { project: await this.#forget(id, project), removed: [], left: [] };

    const ferrets = this.deps.ferrets();
    const removeOne = ferrets?.removeProjectWorktree;
    if (ferrets === undefined || removeOne === undefined || ferrets.checkWorktreeRemoval === undefined)
      throw refuse(
        503,
        'worktrees_unavailable',
        'Ferretry cannot remove worktrees right now, so the project was not deleted. Try again, or delete it and keep its worktrees.',
      );

    const preview = await this.#preview(project);
    if (preview.unreadable.length > 0)
      throw refuse(
        409,
        'worktrees_unreadable',
        `Ferretry could not read the worktrees of ${sentenceList(preview.unreadable)}, so the project was not deleted. Delete it and keep its worktrees, or fix the folder first.`,
        { removed: [], worktrees: [] },
      );

    const targets = preview.worktrees.filter(worktree => worktree.fate === 'remove');
    const left = preview.worktrees
      .filter(worktree => worktree.fate === 'leave')
      .map(worktree => ({ id: worktree.id, reason: worktree.reason ?? 'It stays where it is.' }));

    const working = targets.filter(worktree => worktree.ferrets.length > 0);
    if (working.length > 0)
      throw refuse(
        409,
        'worktree_ferret_live',
        `Stop ${sentenceList(working.flatMap(worktree => worktree.ferrets.map(ferret => ferret.name)))} first: ${working.length === 1 ? 'it is' : 'they are'} working in ${sentenceList(working.map(worktree => worktree.id))}. The project was not deleted.`,
        { removed: [], worktrees: working.map(worktree => worktree.id) },
      );

    const stopped = targets.filter(worktree => worktree.stoppedBy.length > 0);
    if (stopped.length > 0)
      throw refuse(
        409,
        'worktree_stopped',
        `Ferretry cannot remove ${sentenceList(stopped.map(worktree => `${worktree.id} (${sentenceList(worktree.stoppedBy)})`))}. The project was not deleted.`,
        { removed: [], worktrees: stopped.map(worktree => worktree.id) },
      );

    const acceptedUnpushed = new Set(request.accept?.unpushed ?? []);
    const acceptedDirty = new Set(request.accept?.dirty ?? []);
    const unaccepted = targets.filter(
      worktree =>
        (worktree.unpushed.state !== 'none' && !acceptedUnpushed.has(worktree.id)) ||
        (worktree.dirty.length > 0 && !acceptedDirty.has(worktree.id)),
    );
    if (unaccepted.length > 0)
      throw refuse(
        409,
        'worktree_loss_unaccepted',
        `${sentenceList(unaccepted.map(worktree => worktree.id))} would lose work you have not agreed to lose. The project was not deleted.`,
        { removed: [], worktrees: unaccepted.map(worktree => worktree.id) },
      );

    const gone: string[] = [];
    for (const [index, worktree] of targets.entries()) {
      try {
        // Proved again now, not from the preview: the checkout may have moved since it was shown.
        const decision = await ferrets.checkWorktreeRemoval(worktree.id);
        if (decision.reviewedIdentity === undefined || decision.head === undefined)
          throw new Error('its identity could not be proved');
        await removeOne({
          path: worktree.id,
          expectedHead: decision.reviewedIdentity.head,
          expectedIdentity: decision.reviewedIdentity,
          // An override only for what this worktree's own boxes were ticked for.
          overrides: [
            ...(worktree.unpushed.state === 'some' && acceptedUnpushed.has(worktree.id)
              ? (['accept_unpushed_commits'] as const)
              : []),
            ...(worktree.dirty.length > 0 && acceptedDirty.has(worktree.id)
              ? (['discard_worktree_changes'] as const)
              : []),
          ],
        });
      } catch (error) {
        const remaining = targets.slice(index).map(item => item.id);
        throw refuse(
          409,
          'worktree_removal_partial',
          `${gone.length === 0 ? 'No worktree' : `Removed ${gone.length}, then`} ${worktree.id} would not go (${error instanceof Error ? error.message : 'refused'}). The project was not deleted; ${remaining.length} worktree${remaining.length === 1 ? '' : 's'} left. Try again after fixing that.`,
          { removed: gone, worktrees: remaining },
        );
      }
      gone.push(worktree.id);
      await removed(worktree.id).catch(() => undefined);
    }
    return { project: await this.#forget(id, project), removed: gone, left };
  }

  async #forget(id: ProjectId, project: ProjectInfo): Promise<ProjectInfo> {
    const gone = await this.deps.registry.remove(id);
    // Already forgotten by someone else between the read and now: the answer is the record that was read.
    return gone.ok ? gone.value : project;
  }

  async #preview(project: ProjectInfo): Promise<ProjectRemovalPreview> {
    const ferrets = this.deps.ferrets();
    const list = ferrets?.repoWorktrees;
    if (ferrets === undefined || list === undefined)
      throw refuse(503, 'worktrees_unavailable', 'Ferretry cannot read worktrees right now. Try again in a moment.');

    const group = projectGroup(project);
    // Another registered project's ground is never this project's to clear: a repository it shares or holds inside its own
    // folder gives up only the checkouts Ferretry filed under THIS project's group folder, and a checkout filed under
    // another project's group, or at or around another project's folder, is never listed.
    const others = (await this.deps.registry.list()).filter(other => other.id !== project.id);
    const othersGroups = others.map(other => projectGroup(other));
    // Another project's folder that this checkout is, holds, or sits inside.
    const entangled = (row: RepoWorktreeRow): ProjectInfo | undefined =>
      others.find(other => row.path === other.path || isInside(row.path, other.path) || isInside(other.path, row.path));
    const claimed = (row: RepoWorktreeRow): boolean =>
      othersGroups.some(other => filedUnderGroup(row.path, other)) ||
      // What Ferretry filed under this project's own group is this project's wherever it sits (a parent's folder may hold
      // it), and is listed even around another project so it can be named and left; the rest is not this project's to show.
      (!filedUnderGroup(row.path, group) && entangled(row) !== undefined);
    const sharedWithAnother = (repo: { folder: string; commonDirectory: string }): boolean =>
      others.some(
        other =>
          isInside(repo.folder, other.path) || projectCommonDirectories(other).has(resolved(repo.commonDirectory)),
      );
    const ownRepos = repositories(project);
    const own = new Map(ownRepos.map(repo => [resolved(repo.commonDirectory), repo.repo] as const));
    const onlyOurs = new Set(ownRepos.filter(sharedWithAnother).map(repo => resolved(repo.commonDirectory)));
    // Checkouts Ferretry filed under the project's own folder whose repository the project no longer lists.
    const strays = new Map<string, Set<string>>();
    for (const record of (await ferrets.managedWorktrees?.().catch(() => undefined)) ?? []) {
      if (record.removedAt !== undefined || record.unresolved !== undefined) continue;
      const common = resolved(record.commonDirectory);
      if (own.has(common) || !filedUnderGroup(record.path, group)) continue;
      strays.set(common, (strays.get(common) ?? new Set()).add(resolved(record.path)));
    }

    const rows = new Map<string, { row: RepoWorktreeRow; repo: string }>();
    const unreadable: string[] = [];
    let truncated = false;
    const sources: [string, string, ReadonlySet<string> | undefined][] = [
      ...[...own].map(([common, repo]): [string, string, ReadonlySet<string> | undefined] => [common, repo, undefined]),
      ...[...strays].map(([common, paths]): [string, string, ReadonlySet<string> | undefined] => [
        common,
        path.basename(path.dirname(common)),
        paths,
      ]),
    ];
    for (const [common, repo, only] of sources) {
      try {
        const listing = await list(common);
        truncated ||= listing.truncated;
        for (const row of listing.worktrees) {
          if (row.main || row.bare) continue;
          if (only !== undefined && !only.has(resolved(row.path))) continue;
          if (claimed(row)) continue;
          if (onlyOurs.has(common) && !filedUnderGroup(row.path, group)) continue;
          rows.set(resolved(row.path), { row, repo });
        }
      } catch {
        unreadable.push(repo);
      }
    }

    const worktrees: RemovalWorktree[] = [];
    for (const { row, repo } of rows.values())
      worktrees.push(await this.#describe(project, ferrets, row, repo, entangled(row)));
    worktrees.sort((a, b) => a.repo.localeCompare(b.repo) || a.id.localeCompare(b.id));
    return {
      project: { id: project.id, name: project.name },
      folder: project.path,
      worktrees,
      unreadable: unreadable.sort(),
      truncated,
    };
  }

  async #describe(
    project: ProjectInfo,
    ferrets: RemovalFerrets,
    row: RepoWorktreeRow,
    repo: string,
    holds?: ProjectInfo,
  ): Promise<RemovalWorktree> {
    const home = row.path === project.path || isInside(project.path, row.path);
    const checkable = row.tracked !== 'none' && !home && holds === undefined;
    let decision: WorktreeRemovalDecision | undefined;
    if (checkable) decision = await ferrets.checkWorktreeRemoval?.(row.path).catch(() => undefined);

    const blockers = decision?.blockers ?? [];
    const dirty = [
      ...new Set(
        blockers.flatMap(blocker => (DIRTY_BY_CODE[blocker.code] === undefined ? [] : [DIRTY_BY_CODE[blocker.code]!])),
      ),
    ];
    const ahead = row.live.ahead;
    const unpushedBlocked = blockers.some(blocker => blocker.code === 'unpushed_commits');
    const gitUnsure = blockers.some(
      blocker => blocker.code === 'git_error' || blocker.code === 'undetermined_evidence',
    );
    const unpushedState =
      decision !== undefined
        ? unpushedBlocked
          ? 'some'
          : gitUnsure
            ? 'unknown'
            : 'none'
        : ahead === undefined
          ? 'unknown'
          : ahead > 0
            ? 'some'
            : 'none';

    const standing = row.ferrets?.filter(ferret => ferret.active) ?? [];
    const named = await Promise.all(
      standing.map(async ferret => ({
        id: ferret.id,
        name: (await ferrets.get(ferret.id as never).catch(() => undefined))?.name ?? ferret.id,
      })),
    );

    const stoppedBy: string[] = [];
    if (checkable && decision === undefined) stoppedBy.push('Ferretry could not check it safely');
    for (const blocker of blockers) if (blocker.override === undefined) stoppedBy.push(blocker.message);
    if (checkable && row.ferrets === undefined) stoppedBy.push('who is working in it could not be read');

    const left = row.tracked === 'none' || home || holds !== undefined;
    const reason = home
      ? 'It holds the project’s own folder, which stays.'
      : holds !== undefined
        ? `It is, holds or sits inside the project ${holds.name} (${holds.path}), which stays.`
        : row.tracked === 'none'
          ? 'You made it by hand, not Ferretry, so it stays. Remove it with git if you want it gone.'
          : undefined;
    return {
      id: row.path,
      repo,
      ...(row.live.branch === undefined ? {} : { branch: row.live.branch }),
      tracked: row.tracked,
      fate: left ? 'leave' : 'remove',
      ...(reason === undefined ? {} : { reason }),
      unpushed: {
        state: unpushedState,
        ...(unpushedState === 'some' && ahead !== undefined && ahead > 0 ? { commits: ahead } : {}),
        ...(row.live.upstream === undefined ? {} : { upstream: row.live.upstream }),
      },
      remoteBranch: row.live.upstream !== undefined ? 'yes' : row.live.undetermined.length > 0 ? 'unknown' : 'no',
      dirty,
      ferrets: named,
      stoppedBy: left ? [] : stoppedBy,
    };
  }
}
