import type { AsksApiV2, AskRef } from '@ferretry/core-asks/contract/v2';
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import { type BoardApi, type TaskId, UNFILED_PROJECT_ID } from '@ferretry/plugin-board/contract';
import type { ProjectInfo, ProjectsApi } from '@ferretry/plugin-projects/contract';
import type { ProjectPlace } from '../lib/project-place.ts';
import type { WordWorld } from '../lib/subjects.ts';

/** A port that may be off: read at the time of asking, `undefined` while it is not there. */
type Maybe<T> = () => T | undefined;

/**
 * The repository row of a project that a folder belongs to, found by the Git common directory the folder has (so a work tree finds
 * the main checkout's row, wherever the work tree stands). A row written before common directories were kept has each checkout's own
 * `.git`. No match is no row: never a walk up, never a path outside the project.
 */
export function repoOf(project: ProjectInfo, common: string | undefined): string | undefined {
  if (common === undefined) return undefined;
  const top = (path: string): string => (path === '.' ? project.path : `${project.path}/${path}`);
  return (project.repos ?? []).find(row => (row.commonDirectories ?? [`${top(row.path)}/.git`]).includes(common))?.path;
}

/** The ports UL reads, as the one world its places are found in. Asks and Ferrets always run; Projects and Board may be off. */
export function wordWorld(ports: {
  readonly asks: Pick<AsksApiV2, 'show' | 'readAgenda'>;
  readonly ferrets: Pick<FerretsApi, 'get' | 'mayTouch'>;
  readonly projects: Maybe<Pick<ProjectsApi, 'ownershipOfFolder' | 'find'>>;
  readonly board: Maybe<Pick<BoardApi, 'card'>>;
}): WordWorld {
  const projectOfFerret = async (ferret: string): Promise<ProjectPlace | undefined> => {
    const projects = ports.projects();
    if (projects === undefined) return undefined;
    const folder = (await ports.ferrets.get(ferret as FerretId))?.folder;
    if (folder === undefined) return undefined;
    const { project, commonDirectory } = await projects.ownershipOfFolder(folder);
    if (project === undefined) return undefined;
    const repo = repoOf(project, commonDirectory);
    return { project: project.id, ...(repo === undefined ? {} : { repo }) };
  };
  return {
    ask: async id => {
      const ask = await ports.asks.show(id as AskRef);
      // An item with no ferret behind it is the owner's: no ferret touches it.
      return ask === undefined ? undefined : { from: ask.from ?? '', topic: ask.type === 'topic' };
    },
    topicOfItem: async item => (await ports.asks.readAgenda?.(item as AskRef))?.topic,
    task: async id => {
      const card = await ports.board()?.card(id as TaskId);
      if (card === undefined) return undefined;
      const ferret = card.assignee ?? card.owner;
      return {
        topic: (card.topic ?? card.work.topic)?.id,
        ...(card.projectId === UNFILED_PROJECT_ID ? {} : { project: card.projectId }),
        ...(ferret === undefined || ferret === null ? {} : { ferret }),
      };
    },
    mayTouch: (caller, target) => ports.ferrets.mayTouch(caller as FerretId, target as FerretId),
    projectOfFerret,
    projectKnown: async id => {
      const projects = ports.projects();
      return projects === undefined || (await projects.find(id as never)) !== undefined;
    },
  };
}
