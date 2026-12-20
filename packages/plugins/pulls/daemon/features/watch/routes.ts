import {
  ApiError,
  type CallContext,
  decodeParameter,
  errorResponse,
  jsonResponse,
  parseBody,
  type RouteHandler,
} from '@ferretry/kernel/contract';
import { ferretOf, isFerretCall } from '@ferretry/core-gate/contract';
import type { GitAccount } from '@ferretry/plugin-git-accounts/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  PULLS_CODES,
  PokeAnswerSchema,
  PokeRequestSchema,
  settingsOf,
  WatchOverviewSchema,
  WatchPatchSchema,
  WatchProjectIdSchema,
  type PullsConfig,
} from '../../../contract/index.ts';
import type { ConfigDoor } from './config-door.ts';
import { PULLS_FILE, saveProjectSetting } from './save.ts';
import { hasReader } from './repos.ts';
import type { WatchService } from './service.ts';

const BODY_LIMIT = { maxBytes: 4 * 1024 } as const;

/**
 * `?passive=1`: read the status without counting as a screen that is open (the default read, no query, still does, so the PR
 * screens keep their faster look). The only parameter the route knows, and only that value.
 */
const passiveRead = (call: CallContext): boolean => {
  const query = call.request.query;
  if (query.size === 0) return false;
  const values = query.get('passive');
  if (query.size !== 1 || values === undefined || values.length !== 1 || values[0] !== '1')
    throw new ApiError(400, 'the only parameter is passive=1', 'unknown_parameter');
  return true;
};

export interface WatchRouteDeps {
  readonly service: WatchService;
  readonly door: ConfigDoor | undefined;
  readonly config: () => PullsConfig | undefined;
  readonly projects: () => Promise<readonly ProjectInfo[]>;
  readonly accounts: () => Promise<readonly GitAccount[]>;
  /** The projects a ferret works in (by the folder it was started in); none when it is unknown or Ferrets is not there. */
  readonly ferretProjects: (ferret: string) => Promise<readonly string[]>;
}

/**
 * `GET /v1/pulls/watch`: every project's watch status (and the choices it is under); `PATCH /v1/pulls/watch/:project`:
 * turn a project's watch on or off and choose which events notify, written to `config/pulls.yaml` through the kernel's
 * door (so the file stays the source of truth, comments kept). The PATCH names only what changes. `POST /v1/pulls/poke`
 * asks for a repository to be looked at now.
 */
export function watchRoutes(deps: WatchRouteDeps) {
  return {
    'GET /v1/pulls/watch': async (call: CallContext) =>
      jsonResponse(WatchOverviewSchema.parse(await deps.service.overview({ passive: passiveRead(call) }))),

    // The edge: a ferret or the daemon says "I just pushed / opened / merged here", and the repository is looked at now.
    // Answered at once (202): the look itself is the watch's, and extra pokes coalesce into it.
    // A ferret's poke reaches only the repositories of its OWN project (resolved from its credential, never from the body);
    // a poke that names no project and fans out to every project is for the daemon and a person, not for a ferret.
    'POST /v1/pulls/poke': async (call: CallContext) => {
      const body = await parseBody(call.request, PokeRequestSchema, BODY_LIMIT);
      let scope: readonly string[] | undefined;
      if (isFerretCall(call)) {
        const ferret = ferretOf(call);
        scope = ferret === undefined ? [] : await deps.ferretProjects(ferret);
        if (scope.length === 0 || (body.project !== undefined && !scope.includes(body.project)))
          throw new ApiError(403, 'a ferret can only poke the repositories of its own project', PULLS_CODES.refused);
      }
      return jsonResponse(PokeAnswerSchema.parse(await deps.service.poke(body, scope)), 202);
    },

    'PATCH /v1/pulls/watch/:project': async (call: CallContext) => {
      const id = WatchProjectIdSchema.safeParse(decodeParameter(call.params.get('project') ?? ''));
      const project = id.success ? (await deps.projects()).find(each => each.id === id.data) : undefined;
      if (!id.success || project === undefined) throw new ApiError(404, 'no such project', PULLS_CODES.notFound);
      const patch = await parseBody(call.request, WatchPatchSchema, BODY_LIMIT);
      if (deps.door === undefined)
        return errorResponse(503, 'this daemon cannot change its settings yet', PULLS_CODES.refused);
      const saved = await saveProjectSetting(deps.door, deps.config, id.data, patch);
      if (saved.kind === 'damaged')
        return errorResponse(
          422,
          `${PULLS_FILE} does not check, so nothing was written and the file was left as it is: fix it at the machine first`,
          PULLS_CODES.refused,
        );
      if (saved.kind === 'busy')
        return errorResponse(
          409,
          `${PULLS_FILE} kept changing while this was saved, so nothing was written; try again`,
          PULLS_CODES.refused,
        );
      const { next, written } = saved;
      if (written.kind === 'refused')
        return errorResponse(422, `the setting was refused: ${written.reason}`, PULLS_CODES.refused, {
          issues: written.issues,
        });
      const view = {
        project: id.data,
        ...settingsOf(
          { projects: { [id.data]: next } as PullsConfig['projects'] },
          id.data,
          hasReader(project, await deps.accounts()),
        ),
      };
      return written.kind === 'held' ? jsonResponse({ held: written.sentences, view }, 202) : jsonResponse({ view });
    },
  } satisfies Record<string, RouteHandler>;
}
