import { type AuditDraft, isFerretCall } from '@ferretry/core-gate/contract';
import { ApiError, decodeParameter, jsonResponse, type Log, type RouteHandler } from '@ferretry/kernel/contract';
import {
  HOME_FOLDER_CODE,
  INSIDE_PROJECT_CODE,
  PROJECT_HOME_REGISTERED_AUDIT,
  REPO_CLASH_CODE,
  ProjectIdSchema,
  ProjectPathMustBeAbsoluteMessage,
  type RegisterProjectRequest,
  RegisterProjectRequestSchema,
  RenameProjectRequestSchema,
} from '../../contract/index.ts';
import { isHomeOrAbove } from '../features/folders/fence.ts';
import type { ProjectJobs } from '../features/jobs/index.ts';
import { actorOf, auditText } from './audit.ts';
import { parseBody } from './body.ts';
import type { ProjectFolders } from './ports.ts';
import type { ProjectRegistry } from './registry.ts';

/** `GET /v1/projects`: the registered folders, oldest first. */
export const listRoute =
  (registry: ProjectRegistry): RouteHandler =>
  async () =>
    jsonResponse(await registry.list());

/** What the register route needs to audit a confirmed home-folder project: the machine's home, Gate's audit door and a log. */
export interface RegisterRouteDeps {
  readonly home: () => Promise<string>;
  /** Gate's audit door, or nothing when Gate is not there. */
  readonly record: () => ((draft: AuditDraft) => Promise<void>) | undefined;
  readonly log: Pick<Log, 'error'>;
}

/**
 * `POST /v1/projects`. A clone is a job (B5-19 S3): it answers 202 at once with the job in its first phase, the clone runs
 * in the daemon whether or not the tab stays, and `GET /v1/projects/jobs/:id` says where it is. Every other kind answers the
 * record, as it always did. A sole `path` policy failure is a parseable request the daemon refuses (422), unlike a
 * malformed registration body (400): parseBody's structured issues are kept long enough to tell them apart without
 * treating every schema-invalid value as policy-refused.
 */
export const registerRoute =
  (registry: ProjectRegistry, jobs: ProjectJobs, deps?: RegisterRouteDeps): RouteHandler =>
  async call => {
    let request: RegisterProjectRequest;
    try {
      request = await parseBody(call.request, RegisterProjectRequestSchema);
    } catch (error) {
      const relativePathOnly =
        error instanceof ApiError &&
        error.code === 'invalid_request' &&
        error.validationIssues?.length === 1 &&
        error.validationIssues[0]?.path.length === 1 &&
        error.validationIssues[0].path[0] === 'path' &&
        error.validationIssues[0].message === ProjectPathMustBeAbsoluteMessage;
      if (relativePathOnly) throw new ApiError(422, (error as ApiError).message, 'project_registration_failed');
      throw error;
    }
    // "Use my home folder anyway" is a person's word, never a ferret's: a ferret that sends it is refused, not ignored.
    if (request.kind === 'existing-folder' && request.confirmHome === true && isFerretCall(call))
      throw new ApiError(
        403,
        'only a person can confirm using the home folder as a project',
        'home_folder_person_only',
      );
    if (request.kind === 'clone') {
      // Refused BEFORE a job starts, the same 422 as any other kind: a clone must never make a second project inside one.
      const inside = await registry.refuseInside(request);
      if (inside !== undefined)
        throw new ApiError(422, inside.message, INSIDE_PROJECT_CODE, undefined, { project: inside.project });
      const started = jobs.startClone(report => registry.register(request, report));
      if (!started.ok) throw new ApiError(429, started.error.message, started.error.code);
      return jsonResponse(started.value, 202);
    }
    const confirmedHome = request.kind === 'existing-folder' && request.confirmHome === true;
    const registered = await registry.register(request, undefined, { confirmedHome });
    if (!registered.ok) {
      const { code, message, project } = registered.error;
      if (code === INSIDE_PROJECT_CODE || code === REPO_CLASH_CODE)
        throw new ApiError(422, message, code, undefined, { project });
      if (code === HOME_FOLDER_CODE) throw new ApiError(422, message, HOME_FOLDER_CODE);
      throw new ApiError(422, message, 'project_registration_failed');
    }
    if (confirmedHome && deps !== undefined)
      await auditHomeProject(call, deps, registered.value.id, registered.value.path);
    return jsonResponse(registered.value);
  };

/** One line in the audit log when a person made the home folder (or one above it) a project: the id and the folder. */
async function auditHomeProject(
  call: Parameters<RouteHandler>[0],
  deps: RegisterRouteDeps,
  id: string,
  folder: string,
): Promise<void> {
  if (!isHomeOrAbove(folder, await deps.home())) return;
  const record = deps.record();
  if (record === undefined) return;
  await record({
    event: PROJECT_HOME_REGISTERED_AUDIT,
    actor: actorOf(call),
    subject: auditText(id),
    outcome: 'succeeded',
    detail: { folder: auditText(folder) },
  }).catch(error =>
    deps.log.error('a home-folder project was registered and its audit line could not be written', { error }),
  );
}

/**
 * `PATCH /v1/projects/:id` `{name}` (B5-19 S11): renames a project and answers the record. Only the name changes; the id,
 * folder, board and history stay. A person's act (`filesystem.configure`), recorded in the audit log.
 */
export const renameRoute =
  (registry: ProjectRegistry): RouteHandler =>
  async call => {
    const decoded = decodeParameter(call.params.get('id') ?? '');
    const id = ProjectIdSchema.safeParse(decoded);
    if (!id.success) throw new ApiError(400, 'the project id in the path is not usable', 'invalid_project_id');
    const body = await parseBody(call.request, RenameProjectRequestSchema);
    const renamed = await registry.rename(id.data, body.name);
    if (!renamed.ok) throw new ApiError(404, renamed.error.message, 'not-found');
    return jsonResponse(renamed.value);
  };

/**
 * `GET /v1/projects/:id/folder`: whether the folder the project was registered at is still a folder on this machine. A project
 * whose folder was moved on disk answers `present: false`, and its page offers to point at the new folder.
 */
export const folderRoute =
  (registry: ProjectRegistry, folders: Pick<ProjectFolders, 'isDirectory'>): RouteHandler =>
  async call => {
    const id = ProjectIdSchema.safeParse(decodeParameter(call.params.get('id') ?? ''));
    if (!id.success) throw new ApiError(400, 'the project id in the path is not usable', 'invalid_project_id');
    const project = await registry.find(id.data);
    if (project === undefined) throw new ApiError(404, `no project ${id.data}`, 'not-found');
    return jsonResponse({ present: await folders.isDirectory(project.path) });
  };
