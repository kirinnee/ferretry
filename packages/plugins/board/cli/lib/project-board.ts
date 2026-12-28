import type { BoardProject, BoardProjectsResponse, BoardSwitch } from '../../contract/index.ts';
import { refuse } from './errors.ts';
import type { BoardOutput, ProjectGateway } from './ports.ts';

const asJson = (value: unknown): string => JSON.stringify(value, null, 2);

export interface ProjectTarget {
  readonly project?: string;
  readonly json: boolean;
}

/**
 * Which board a command means: the one named by `--project` (its id or its name), else the board of the
 * calling session. A caller with neither is told what to pass.
 */
export function resolveBoardProject(requested: string | undefined, listing: BoardProjectsResponse): BoardProject {
  const wanted = requested?.trim();
  if (wanted !== undefined && wanted !== '') {
    const folded = wanted.toLowerCase();
    const found =
      listing.projects.find(project => project.id === wanted) ??
      listing.projects.find(project => project.name.toLowerCase() === folded);
    return (
      found ?? refuse(`no project "${wanted}"; boards: ${listing.projects.map(project => project.name).join(', ')}`)
    );
  }
  const current = listing.projects.find(project => project.id === listing.current);
  return (
    current ??
    refuse(`say which project: --project <name>; boards: ${listing.projects.map(project => project.name).join(', ')}`)
  );
}

/** Whether a project uses the board, who decided, and what that means for a ferret there. */
function renderBoardSwitch(state: BoardSwitch, projectName: string): string {
  const who: Record<BoardSwitch['setBy'], string> = {
    default: state.on ? 'on unless the owner turns it off' : 'off unless the owner turns it on',
    owner: `set by the owner (${state.setAt ?? 'unknown'})`,
  };
  const meaning = state.on
    ? 'Ferrets here keep a task for their work.'
    : 'Ferrets here make no task unless the owner asks for one or their lead hands them one. The owner switches it on, in the app.';
  return `${projectName}: board ${state.on ? 'on' : 'off'} — ${who[state.setBy]}.\n${meaning}`;
}

/** `fy board status|on|off` — each reads the board list once to find the project, then acts. */
export class ProjectController {
  constructor(
    private readonly gateway: ProjectGateway,
    private readonly output: Pick<BoardOutput, 'success'>,
  ) {}

  private async target(project: string | undefined): Promise<BoardProject> {
    return resolveBoardProject(project, await this.gateway.projects());
  }

  /** `fy board status`: whether the project uses the board (docs/board.md § A project's board is on unless you turn it off). */
  async status(target: ProjectTarget): Promise<void> {
    const board = await this.target(target.project);
    const state = await this.gateway.switchOf(board.id);
    this.output.success(target.json ? asJson(state) : renderBoardSwitch(state, board.name));
  }

  /** `fy board on|off`: the owner's switch. The daemon refuses a ferret, which must ask the owner first. */
  async turn(target: ProjectTarget, on: boolean): Promise<void> {
    const board = await this.target(target.project);
    const state = await this.gateway.setSwitch(board.id, on);
    this.output.success(target.json ? asJson(state) : renderBoardSwitch(state, board.name));
  }
}
