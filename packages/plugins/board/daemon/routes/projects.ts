import { ApiError, type RouteHandler } from '@ferretry/kernel/contract';
import { callerIsAgent, parseActor } from '@ferretry/core-gate/contract';
import {
  type BoardProject,
  type BoardProjectId,
  BoardProjectIdSchema,
  type BoardProjectsResponse,
  type BoardSwitch,
  BoardSwitchRequestSchema,
  BOARD_SWITCH_OWNER_ONLY,
  type ProjectNeeds,
} from '../../contract/index.ts';
import { ProjectNeedsIncomplete } from '../lib/board/index.ts';
import { answer, parseBody, pathParameter } from './http.ts';

/** The board's projects, as the routes need them. */
export interface BoardProjectsSubsystem {
  projects(): Promise<readonly BoardProject[]>;
  project(projectId: BoardProjectId): Promise<BoardProject | undefined>;
  projectOf(ferret: string): Promise<BoardProjectId>;
}

/** Whether each board is used (`docs/board.md` § A project's board is on unless you turn it off): read by anybody, switched by the owner. */
export interface BoardSwitchSubsystem {
  read(projectId: BoardProjectId): Promise<BoardSwitch>;
  set(projectId: BoardProjectId, on: boolean): Promise<BoardSwitch>;
}

/** What waits on the owner in one project, counted over every task and ask (`GET …/needs`). */
export interface ProjectNeedsSubsystem {
  read(projectId: BoardProjectId, mayReadAsks: boolean): Promise<ProjectNeeds>;
}

type Call = Parameters<RouteHandler>[0];

/**
 * The ferret behind an AGENT caller, or `undefined` for a person. Who is an agent is the one class predicate's answer
 * (`callerIsAgent`); an agent with no ferret to name (a bare warden) is refused, never taken for the owner.
 */
const ferretOf = (call: Call): string | undefined => {
  if (!callerIsAgent(call.credential, call.actor)) return undefined;
  if (call.credential?.tokenClass === 'ferret') return call.credential.ferret;
  const { kind, id } = parseActor(call.actor ?? '');
  if (kind !== 'ferret' || id === undefined || id.trim() === '')
    throw new ApiError(403, 'an agent acts on the board only from its own ferret', 'forbidden');
  return id;
};

const projectId = (call: Call): BoardProjectId => {
  const parsed = BoardProjectIdSchema.safeParse(pathParameter(call, 'projectId', 'project id'));
  if (!parsed.success) throw new ApiError(400, 'the project id in the path is not usable', 'invalid_project_id');
  return parsed.data;
};

/**
 * The board's project list and whether each project uses the board. Project paths are private daemon state,
 * so these are operator-scoped like the project registry.
 */
export function boardProjectRoutes(
  boards: BoardProjectsSubsystem,
  switches: BoardSwitchSubsystem,
  needs: ProjectNeedsSubsystem,
): {
  readonly 'GET /v1/board/projects': RouteHandler;
  readonly 'GET /v1/board/projects/:projectId/needs': RouteHandler;
  readonly 'GET /v1/board/projects/:projectId/switch': RouteHandler;
  readonly 'PUT /v1/board/projects/:projectId/switch': RouteHandler;
} {
  const known = async (id: BoardProjectId): Promise<void> => {
    if ((await boards.project(id)) === undefined) throw new ApiError(404, `no board for project ${id}`, 'not-found');
  };
  return {
    'GET /v1/board/projects': async call =>
      await answer(async () => {
        const ferret = ferretOf(call);
        const current = ferret === undefined ? null : await boards.projectOf(ferret);
        const body: BoardProjectsResponse = { projects: [...(await boards.projects())], current };
        return body;
      }),
    'GET /v1/board/projects/:projectId/needs': async call =>
      await answer(async () => {
        const id = projectId(call);
        // A project the registry does not know (or has forgotten) is 404 before anything is read;
        await known(id);
        try {
          // A ferret reads no owner's asks: the tasks alone, said out loud.
          return await needs.read(id, ferretOf(call) === undefined);
        } catch (error) {
          // A total that could not be read in full is never given: the app keeps its last count and says so.
          if (error instanceof ProjectNeedsIncomplete)
            throw new ApiError(
              503,
              `Couldn't count what waits on you: ${error.reason}. Try again in a moment.`,
              'needs-incomplete',
            );
          throw error;
        }
      }),
    'GET /v1/board/projects/:projectId/switch': async call =>
      await answer(async () => {
        const id = projectId(call);
        await known(id);
        return await switches.read(id);
      }),
    'PUT /v1/board/projects/:projectId/switch': async call => {
      const id = projectId(call);
      const request = await parseBody(call, BoardSwitchRequestSchema);
      if (callerIsAgent(call.credential, call.actor)) throw new ApiError(403, BOARD_SWITCH_OWNER_ONLY, 'owner-only');
      return await answer(async () => {
        await known(id);
        return await switches.set(id, request.on);
      });
    },
  };
}
