/**
 * THE BOARDS THERE ARE: the Unfiled board first, then one per registered project. What the board asks of projects (which
 * board a ferret works on, the order a project's repos merge in) and what its project list shows.
 */
import { type BoardProject, type BoardProjectId, UNFILED_PROJECT_ID } from '../../../contract/index.ts';
import type { ProjectBoards } from '../board/ports.ts';
import type { FerretProjects } from './ferret-projects.ts';
import type { ProjectRegistry } from './ports.ts';

const UNFILED_PROJECT_NAME = 'Unfiled';

export class ProjectBoardService implements ProjectBoards {
  constructor(
    private readonly registry: ProjectRegistry,
    private readonly ferrets: Pick<FerretProjects, 'projectOf'>,
  ) {}

  projectOf(ferretId: string): Promise<BoardProjectId> {
    return this.ferrets.projectOf(ferretId);
  }

  repoOrder(projectId: BoardProjectId): Promise<readonly string[]> {
    return this.registry.repoOrder(projectId);
  }

  /** The Unfiled board first, then every registered project. */
  async projects(): Promise<readonly BoardProject[]> {
    const boards: BoardProject[] = [{ id: UNFILED_PROJECT_ID, name: UNFILED_PROJECT_NAME, path: null }];
    for (const project of await this.registry.projects()) {
      boards.push({
        id: project.id as BoardProjectId,
        name: project.name,
        path: project.path,
        repoOrder: [...(await this.registry.repoOrder(project.id))],
      });
    }
    return boards;
  }

  async project(projectId: BoardProjectId): Promise<BoardProject | undefined> {
    return (await this.projects()).find(board => board.id === projectId);
  }
}
