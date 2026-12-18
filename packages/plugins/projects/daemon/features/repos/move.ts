import { ApiError, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import { join } from 'node:path';
import {
  DIFFERENT_REPO_CODE,
  HOME_FOLDER_CODE,
  INSIDE_PROJECT_CODE,
  MoveProjectRequestSchema,
  type ProjectId,
  type ProjectInfo,
  type ProjectRefusal,
  REPO_CLASH_CODE,
} from '../../../contract/index.ts';
import { parseBody } from '../../lib/body.ts';
import type { ProjectFolders } from '../../lib/ports.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';
import { outsideHomeGate } from '../folders/outside-gate.ts';
import { sameRepoVet } from './same-repo.ts';
import { PLAIN_SCAN_MS, keepScan, projectId } from './routes.ts';
import type { ScanDeps } from './scan.ts';

/** What a refused move answers: the project it names where one is involved, the home-folder question, or the daemon's own sentence. */
const moveRefusal = (refusal: ProjectRefusal): ApiError => {
  if (refusal.code === 'not_found') return new ApiError(404, refusal.message, 'not-found');
  if (refusal.code === HOME_FOLDER_CODE || refusal.code === DIFFERENT_REPO_CODE)
    return new ApiError(422, refusal.message, refusal.code);
  if (refusal.code === INSIDE_PROJECT_CODE || refusal.code === REPO_CLASH_CODE)
    return new ApiError(422, refusal.message, refusal.code, undefined, { project: refusal.project });
  return new ApiError(422, refusal.message, 'project_move_refused');
};

/**
 * `POST /v1/projects/:id/move` `{folder, confirmHome?, confirmDifferent?}` (Projects design, "Folder moved"): the project keeps its id and points at
 * the folder it was moved to. A person's act (`filesystem.configure`), recorded in the audit log by the project id alone.
 * Before anything is written the new folder is looked through for its repositories: when none of them is a repository the project
 * was set up with, the move is refused as `different_repo` ("This folder's repo is X; the project's was Y. Move anyway?") unless the
 * person sent `confirmDifferent`. The look is bounded as the plain scan is; what the scan after the move finds is kept (a repository
 * found again keeps its account), and a scan that cannot run leaves the move done: the person can scan again from the
 * project's settings. The linked worktrees git can find for the project's repositories are then repaired (`git worktree repair`),
 * and the answer is the project as it is now with how many were repaired and how many were left.
 */
export const moveRoute =
  (
    registry: ProjectRegistry,
    scan: ScanDeps,
    folders: Pick<ProjectFolders, 'repairWorktrees'>,
    listChanged: (id: ProjectId) => void = () => undefined,
    now: () => number = () => performance.now(),
  ): RouteHandler =>
  async call => {
    const id = projectId(call.params.get('id'));
    const body = await parseBody(call.request, MoveProjectRequestSchema);
    const before = await registry.find(id);
    // ONE outside-home decision per call: the look before the move and the scan after it share it.
    let decided: Promise<void> | undefined;
    const gate = (): Promise<void> => {
      decided ??= outsideHomeGate(call)();
      return decided;
    };
    const started = now();
    const expired = (): boolean => now() - started >= PLAIN_SCAN_MS;
    const moved = await registry.move(id, body.folder, {
      confirmedHome: body.confirmHome === true,
      ...(body.confirmDifferent === true ? {} : { vet: sameRepoVet(scan, gate, expired) }),
    });
    if (!moved.ok) throw moveRefusal(moved.error);
    if (before?.path === moved.value.path) return jsonResponse(moved.value);
    const scanStarted = now();
    try {
      await keepScan(
        registry,
        { ...scan, expired: () => now() - scanStarted >= PLAIN_SCAN_MS },
        listChanged,
        moved.value,
        gate,
      );
    } catch {
      // The move is done and the old list is still the record's; "Scan again" in the project's settings tries once more.
    }
    const project = (await registry.find(id)) ?? moved.value;
    return jsonResponse({ ...project, worktrees: await repairWorktrees(folders, project) });
  };

/** `git worktree repair` in each repository of the moved project, one after another; the counts add up. */
const repairWorktrees = async (
  folders: Pick<ProjectFolders, 'repairWorktrees'>,
  project: ProjectInfo,
): Promise<{ repaired: number; left: number }> => {
  const total = { repaired: 0, left: 0 };
  for (const repo of project.repos ?? []) {
    const done = await folders.repairWorktrees(repo.path === '.' ? project.path : join(project.path, repo.path));
    total.repaired += done.repaired;
    total.left += done.left;
  }
  return total;
};
