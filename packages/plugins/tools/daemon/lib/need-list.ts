import type { ToolNeedRow } from '../../contract/index.ts';
import type { OpenNeeds, ProjectDirectory } from './ports.ts';
import { knownProjects } from './projects.ts';

/** `GET /v1/tools/needs`: the open tool requests, each naming its project. A project no longer registered is named by its id. */
export async function openNeeds(deps: {
  readonly projects: ProjectDirectory;
  readonly asks: OpenNeeds;
}): Promise<readonly ToolNeedRow[]> {
  const names = new Map((await knownProjects(deps.projects)).map(project => [project.id, project.name]));
  return (await deps.asks.open()).map(need => ({
    ask: need.ask,
    tool: need.tool,
    project: { id: need.project, name: names.get(need.project) ?? need.project },
    ...(need.ferret === undefined ? {} : { ferret: need.ferret }),
    at: need.at,
    ...(need.update === undefined ? {} : { update: need.update }),
  }));
}
