import type { AsksApiV2, AskRef } from '@ferretry/core-asks/contract/v2';
import type { FerretId, FerretsApi } from '@ferretry/core-ferrets/contract';
import type { BoardApi, TaskId } from '@ferretry/plugin-board/contract';
import type { ProjectsApi } from '@ferretry/plugin-projects/contract';
import type { WordWorld } from '../lib/subjects.ts';

/** A port that may be off: read at the time of asking, `undefined` while it is not there. */
type Maybe<T> = () => T | undefined;

/** The ports UL reads, as the one world its places are found in. Asks and Ferrets always run; Projects and Board may be off. */
export function wordWorld(ports: {
  readonly asks: Pick<AsksApiV2, 'show' | 'readAgenda'>;
  readonly ferrets: Pick<FerretsApi, 'get' | 'mayTouch'>;
  readonly projects: Maybe<Pick<ProjectsApi, 'ownershipOfFolder' | 'find'>>;
  readonly board: Maybe<Pick<BoardApi, 'card'>>;
}): WordWorld {
  const projectOfFerret = async (ferret: string): Promise<string | undefined> => {
    const projects = ports.projects();
    if (projects === undefined) return undefined;
    const folder = (await ports.ferrets.get(ferret as FerretId))?.folder;
    return folder === undefined ? undefined : (await projects.ownershipOfFolder(folder)).project?.id;
  };
  return {
    ask: async id => {
      const ask = await ports.asks.show(id as AskRef);
      return ask === undefined ? undefined : { from: ask.from, topic: ask.type === 'topic' };
    },
    topicOfItem: async item => (await ports.asks.readAgenda?.(item as AskRef))?.topic,
    task: async id => {
      const card = await ports.board()?.card(id as TaskId);
      return card === undefined ? undefined : { topic: card.topic ?? card.work.topic, project: card.project };
    },
    mayTouch: (caller, target) => ports.ferrets.mayTouch(caller as FerretId, target as FerretId),
    projectOfFerret,
    projectKnown: async id => {
      const projects = ports.projects();
      return projects === undefined || (await projects.find(id as never)) !== undefined;
    },
  };
}
