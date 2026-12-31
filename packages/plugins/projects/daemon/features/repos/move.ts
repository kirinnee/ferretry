import { isFerretCall } from '@ferretry/core-gate/contract';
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
  type WorktreeMoveReport,
  REPO_CLASH_CODE,
} from '../../../contract/index.ts';
import { parseBody } from '../../lib/body.ts';
import type { ProjectFolders } from '../../lib/ports.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';
import { outsideHomeGate } from '../folders/outside-gate.ts';
import { MoveConfirmations } from '../folders/moved.ts';
import { commonClash } from './common-clash.ts';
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
 * Before anything is written the effective destination set, its Git attachment and every saved repository path are verified
 * inside the registry's serial update. Different or unknown
 * identity is refused as `different_repo` unless the person sent `confirmDifferent`. The look is bounded as the plain scan is;
 * what the scan after the move finds is kept (a repository
 * found again keeps its account), and a scan that cannot run leaves the move done: the person can scan again from the
 * project's settings. Every discovered checkout is inspected for broken worktree links. Manual commands are offered only
 * when ownership of the entire inventory is verified; otherwise each path carries an explanation. No repair runs automatically.
 */
export const moveRoute =
  (
    registry: ProjectRegistry,
    scan: ScanDeps,
    folders: Pick<ProjectFolders, 'repairWorktrees'>,
    listChanged: (id: ProjectId) => void = () => undefined,
    now: () => number = () => performance.now(),
    confirmations: MoveConfirmations = new MoveConfirmations(),
  ): RouteHandler =>
  async call => {
    const id = projectId(call.params.get('id'));
    const body = await parseBody(call.request, MoveProjectRequestSchema);
    const before = await registry.find(id);
    // ONE outside-home decision per call: the look before the move and the scan after it share it.
    let decided: Promise<void> | undefined;
    // "Use my home folder anyway" is a person's word, never a ferret's: a ferret that sends it is refused, as when it adds a project.
    if (body.confirmHome === true && isFerretCall(call))
      throw new ApiError(
        403,
        'only a person can confirm using the home folder as a project',
        'home_folder_person_only',
      );
    const gate = (): Promise<void> => {
      decided ??= outsideHomeGate(call)();
      return decided;
    };
    const started = now();
    const expired = (): boolean => now() - started >= PLAIN_SCAN_MS;
    const sameRepo = sameRepoVet(scan, gate, expired);
    // A repository has one owner whatever its checkouts: the folder's Git directory may be one another project's scan recorded.
    const vet = async (
      project: ProjectInfo,
      root: string,
      git: ProjectInfo['git'],
      home: string,
    ): Promise<ProjectRefusal | undefined> =>
      (git === undefined
        ? undefined
        : commonClash(await registry.list(), project.id, git.commonDirectory, root, home)) ??
      (body.confirmDifferent === true ? undefined : await sameRepo(project, root, git));
    confirmations.note(id, { confirmedDifferent: body.confirmDifferent === true });
    let moved: Awaited<ReturnType<ProjectRegistry['move']>>;
    try {
      moved = await registry.move(id, body.folder, { confirmedHome: body.confirmHome === true, vet });
    } finally {
      confirmations.take(id);
    }
    if (!moved.ok) throw moveRefusal(moved.error);
    if (before?.path === moved.value.path) return jsonResponse(moved.value);
    const scanStarted = now();
    let checkouts: readonly string[] = [];
    try {
      await keepScan(
        registry,
        { ...scan, expired: () => now() - scanStarted >= PLAIN_SCAN_MS },
        listChanged,
        moved.value,
        gate,
        undefined,
        paths => {
          checkouts = paths;
        },
      );
    } catch {
      // The move is done and the old list is still the record's; "Scan again" in the project's settings tries once more.
    }
    const project = (await registry.find(id)) ?? moved.value;
    return jsonResponse({
      ...project,
      worktrees: await repairWorktrees(folders, project, checkouts, before?.path ?? moved.value.path),
    });
  };

/** Inspect every discovered checkout, including every clone of a grouped remote and the move's own destination. */
const repairWorktrees = async (
  folders: Pick<ProjectFolders, 'repairWorktrees'>,
  project: ProjectInfo,
  checkouts: readonly string[],
  from: string,
): Promise<import('../../lib/worktree-repair.ts').WorktreeRepair> => {
  const total = { repaired: 0, left: 0 };
  const reports = new Map<string, WorktreeMoveReport>();
  for (const path of new Set([...checkouts.map(path => join(project.path, path)), project.path])) {
    const done = await folders.repairWorktrees(path, { from, to: project.path });
    for (const report of done.reports ?? []) {
      // A later inspection of the same path cannot replace an ownership warning with a runnable command.
      if (!reports.has(report.path) || 'reason' in report) reports.set(report.path, report);
    }
    total.repaired += done.repaired;
    total.left += done.left;
  }
  return reports.size === 0 ? total : { ...total, left: reports.size, reports: [...reports.values()] };
};
