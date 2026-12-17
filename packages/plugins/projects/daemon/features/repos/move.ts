import { ApiError, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import {
  HOME_FOLDER_CODE,
  INSIDE_PROJECT_CODE,
  MoveProjectRequestSchema,
  type ProjectId,
  type ProjectRefusal,
  REPO_CLASH_CODE,
} from '../../../contract/index.ts';
import { parseBody } from '../../lib/body.ts';
import type { ProjectRegistry } from '../../lib/registry.ts';
import { outsideHomeGate } from '../folders/outside-gate.ts';
import { PLAIN_SCAN_MS, keepScan, projectId } from './routes.ts';
import type { ScanDeps } from './scan.ts';

/** What a refused move answers: the project it names where one is involved, the home-folder question, or the daemon's own sentence. */
const moveRefusal = (refusal: ProjectRefusal): ApiError => {
  if (refusal.code === 'not_found') return new ApiError(404, refusal.message, 'not-found');
  if (refusal.code === HOME_FOLDER_CODE) return new ApiError(422, refusal.message, HOME_FOLDER_CODE);
  if (refusal.code === INSIDE_PROJECT_CODE || refusal.code === REPO_CLASH_CODE)
    return new ApiError(422, refusal.message, refusal.code, undefined, { project: refusal.project });
  return new ApiError(422, refusal.message, 'project_move_refused');
};

/**
 * `POST /v1/projects/:id/move` `{folder, confirmHome?}` (Projects design, "Folder moved"): the project keeps its id and points at
 * the folder it was moved to. A person's act (`filesystem.configure`), recorded in the audit log by the project id alone.
 * The new folder is then looked through for repositories, bounded as the plain scan is; what that finds is kept (a repository
 * found again keeps its account), and a scan that cannot run leaves the move done: the person can scan again from the
 * project's settings. Answers the project as it is now.
 */
export const moveRoute =
  (
    registry: ProjectRegistry,
    scan: ScanDeps,
    listChanged: (id: ProjectId) => void = () => undefined,
    now: () => number = () => performance.now(),
  ): RouteHandler =>
  async call => {
    const id = projectId(call.params.get('id'));
    const body = await parseBody(call.request, MoveProjectRequestSchema);
    const before = await registry.find(id);
    const moved = await registry.move(id, body.folder, { confirmedHome: body.confirmHome === true });
    if (!moved.ok) throw moveRefusal(moved.error);
    if (before?.path === moved.value.path) return jsonResponse(moved.value);
    let decided: Promise<void> | undefined;
    const gate = (): Promise<void> => {
      decided ??= outsideHomeGate(call)();
      return decided;
    };
    const started = now();
    try {
      await keepScan(
        registry,
        { ...scan, expired: () => now() - started >= PLAIN_SCAN_MS },
        listChanged,
        moved.value,
        gate,
      );
    } catch {
      // The move is done and the old list is still the record's; "Scan again" in the project's settings tries once more.
    }
    return jsonResponse((await registry.find(id)) ?? moved.value);
  };
