import { ApiError, type CallContext, errorResponse, jsonResponse } from '@ferretry/kernel/contract';
import { rawAnswer, serveEndpoints } from '@ferretry/kernel/manifest';
import type { GitAccount } from '@ferretry/plugin-git-accounts/contract';
import { ProjectIdSchema, type ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  linkNames,
  PULLS_CODES,
  settingsOf,
  WatchEndpoints,
  WatchProjectIdSchema,
  type PullsConfig,
} from '../../../contract/index.ts';
import type { ConfigDoor } from './config-door.ts';
import { PULLS_FILE, saveProjectSetting } from './save.ts';
import { hasReader } from './repos.ts';
import type { WatchService } from './service.ts';

/**
 * The status read's two parameters. `?passive=1`: read without counting as a screen that is open (the default read, no query, still
 * does, so the PR screens keep their faster look). `?project=<id>`: the project this screen shows, so its repositories are
 * looked at first; it speeds nothing up by itself. Nothing else is known, and nothing but these values.
 */
const readOptions = (call: CallContext): { readonly passive: boolean; readonly project?: string } => {
  const query = call.request.query;
  if (query.size === 0) return { passive: false };
  const refuse = (): never => {
    throw new ApiError(400, 'the only parameters are passive=1 and project=<id>', 'unknown_parameter');
  };
  if ([...query.keys()].some(key => key !== 'passive' && key !== 'project')) return refuse();
  const passive = query.get('passive');
  const project = query.get('project');
  if (passive !== undefined && (passive.length !== 1 || passive[0] !== '1')) return refuse();
  if (project !== undefined && project.length !== 1) return refuse();
  const named = project === undefined ? undefined : ProjectIdSchema.safeParse(project[0]);
  if (named !== undefined && !named.success) return refuse();
  return { passive: passive !== undefined, ...(named?.success ? { project: named.data } : {}) };
};

export interface WatchRouteDeps {
  readonly service: WatchService;
  readonly door: ConfigDoor | undefined;
  readonly config: () => PullsConfig | undefined;
  readonly projects: () => Promise<readonly ProjectInfo[]>;
  readonly accounts: () => Promise<readonly GitAccount[]>;
}

/**
 * `GET /v1/pulls/watch`: every project's watch status (and the choices it is under); `PATCH /v1/pulls/watch/:project`:
 * turn a project's watch on or off and choose which events notify, written to `config/pulls.yaml` through the kernel's
 * door (so the file stays the source of truth, comments kept). The PATCH names only what changes.
 */
export function watchRoutes(deps: WatchRouteDeps) {
  return serveEndpoints(WatchEndpoints, {
    overview: async ({ call }) => await deps.service.overview(readOptions(call)),

    // Passive: a link on a screen is no reason to look at GitHub sooner.
    names: async ({ params }) => {
      const { projects } = await deps.service.overview({ passive: true });
      return linkNames(projects.find(view => view.project === params.project));
    },

    patch: async ({ params, body: patch }) => {
      const id = WatchProjectIdSchema.safeParse(params.project);
      const project = id.success ? (await deps.projects()).find(each => each.id === id.data) : undefined;
      if (!id.success || project === undefined) throw new ApiError(404, 'no such project', PULLS_CODES.notFound);
      if (deps.door === undefined)
        return rawAnswer(errorResponse(503, 'this daemon cannot change its settings yet', PULLS_CODES.refused));
      const saved = await saveProjectSetting(deps.door, deps.config, id.data, patch);
      if (saved.kind === 'damaged')
        return rawAnswer(
          errorResponse(
            422,
            `${PULLS_FILE} does not check, so nothing was written and the file was left as it is: fix it at the machine first`,
            PULLS_CODES.refused,
          ),
        );
      if (saved.kind === 'busy')
        return rawAnswer(
          errorResponse(
            409,
            `${PULLS_FILE} kept changing while this was saved, so nothing was written; try again`,
            PULLS_CODES.refused,
          ),
        );
      const { next, written } = saved;
      if (written.kind === 'refused')
        return rawAnswer(
          errorResponse(422, `the setting was refused: ${written.reason}`, PULLS_CODES.refused, {
            issues: written.issues,
          }),
        );
      const view = {
        project: id.data,
        ...settingsOf(
          { projects: { [id.data]: next } as PullsConfig['projects'] },
          id.data,
          hasReader(project, await deps.accounts()),
        ),
      };
      return written.kind === 'held' ? rawAnswer(jsonResponse({ held: written.sentences, view }, 202)) : { view };
    },
  });
}
