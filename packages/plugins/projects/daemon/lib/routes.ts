import { ApiError, decodeParameter, jsonResponse, type RouteHandler } from '@ferretry/kernel/contract';
import {
  INSIDE_PROJECT_CODE,
  REPO_CLASH_CODE,
  ProjectIdSchema,
  ProjectPathMustBeAbsoluteMessage,
  type RegisterProjectRequest,
  RegisterProjectRequestSchema,
  RenameProjectRequestSchema,
} from '../../contract/index.ts';
import type { ProjectJobs } from '../features/jobs/index.ts';
import { parseBody } from './body.ts';
import type { ProjectRegistry } from './registry.ts';

/** `GET /v1/projects`: the registered folders, oldest first. */
export const listRoute =
  (registry: ProjectRegistry): RouteHandler =>
  async () =>
    jsonResponse(await registry.list());

/**
 * `POST /v1/projects`. A clone is a job (B5-19 S3): it answers 202 at once with the job in its first phase, the clone runs
 * in the daemon whether or not the tab stays, and `GET /v1/projects/jobs/:id` says where it is. Every other kind answers the
 * record, as it always did. A sole `path` policy failure is a parseable request the daemon refuses (422), unlike a
 * malformed registration body (400): parseBody's structured issues are kept long enough to tell them apart without
 * treating every schema-invalid value as policy-refused.
 */
export const registerRoute =
  (registry: ProjectRegistry, jobs: ProjectJobs): RouteHandler =>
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
    if (request.kind === 'clone') {
      // Refused BEFORE a job starts, the same 422 as any other kind: a clone must never make a second project inside one.
      const inside = await registry.refuseInside(request);
      if (inside !== undefined)
        throw new ApiError(422, inside.message, INSIDE_PROJECT_CODE, undefined, { project: inside.project });
      const started = jobs.startClone(report => registry.register(request, report));
      if (!started.ok) throw new ApiError(429, started.error.message, started.error.code);
      return jsonResponse(started.value, 202);
    }
    const registered = await registry.register(request);
    if (!registered.ok) {
      const { code, message, project } = registered.error;
      if (code === INSIDE_PROJECT_CODE || code === REPO_CLASH_CODE)
        throw new ApiError(422, message, code, undefined, { project });
      throw new ApiError(422, message, 'project_registration_failed');
    }
    return jsonResponse(registered.value);
  };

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

/** `DELETE /v1/projects/:id`: forgets a project and answers the record it removed. The folder is left alone. */
export const removeRoute =
  (registry: ProjectRegistry): RouteHandler =>
  async call => {
    const decoded = decodeParameter(call.params.get('id') ?? '');
    const id = ProjectIdSchema.safeParse(decoded);
    if (!id.success) throw new ApiError(400, 'the project id in the path is not usable', 'invalid_project_id');
    const removed = await registry.remove(id.data);
    if (!removed.ok) throw new ApiError(404, removed.error.message, 'not-found');
    return jsonResponse(removed.value);
  };
