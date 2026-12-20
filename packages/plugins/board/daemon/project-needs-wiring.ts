/**
 * THE PROJECT-NEEDS READER, built over the board's own parts (`GET /v1/board/projects/:projectId/needs`): the tasks that
 * wait in its lanes (`WaitingTasks`), Asks' list of what waits on the owner (read once per Asks change, shared by every project),
 * the board's one answer for which project a ferret works in (each folder asked of Git once) and Asks' link from an ask to its
 * task. It lives in its own module so the plugin's shared wiring files do not grow for it.
 */
import { ferretsOfAsk } from '@ferretry/core-asks/contract/v2';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { allRows } from './adapters/asks.ts';
import type { WaitingTasks } from './adapters/store/waiting-tasks.ts';
import { type BoardService, OwnerAsksByProject, ProjectNeedsReader, type TaskAskLinks } from './lib/board/index.ts';
import {
  type FerretProjectFactSource,
  FerretProjects,
  KeptRepositories,
  type ProjectRegistry,
  type RepositoryProbe,
  SCRATCH_ROOTS,
} from './lib/lanes/index.ts';

export interface ProjectNeedsWiring {
  readonly reader: ProjectNeedsReader;
  /** Asks changed: the owner's asks are read again for the next caller. */
  readonly asksChanged: () => void;
}

/**
 * How long a ferret's project is taken as known while nothing says it changed: a work tree can be repaired by hand, with no word
 * from Asks or Projects. One window for the Git answers and the filing made from them, so they never add up.
 */
export const PROJECTS_KNOWN_MS = 5 * 60_000;

export const projectNeeds = (parts: {
  readonly service: Pick<BoardService, 'laneSetsFor'>;
  readonly waiting: Pick<WaitingTasks, 'counts' | 'one' | 'among'>;
  readonly asks: Pick<AsksApiV2, 'find'>;
  readonly laneFacts: {
    readonly ferrets: FerretProjectFactSource;
    readonly registry: ProjectRegistry;
    readonly probe: RepositoryProbe;
  };
  readonly links: Pick<TaskAskLinks, 'tasksOf'>;
  readonly nowMs: () => number;
}): ProjectNeedsWiring => {
  const { ferrets: facts, registry, probe } = parts.laneFacts;
  // The board's own rule for a ferret's project, over Git answers that are kept: each folder is asked about once.
  const repositories = new KeptRepositories(probe);
  const works = new FerretProjects(facts, registry, repositories, SCRATCH_ROOTS);
  let listed = '';
  const owners = new OwnerAsksByProject({
    // What waits on the owner right now: open, not snoozed, not resting on its ferret, and not a notice.
    rows: async () =>
      (await allRows(parts.asks, { in: 'me' })).flatMap(row => {
        if (row.waiting !== 'owner' || row.type === 'notice') return [];
        const ferrets = ferretsOfAsk(row);
        return [{ id: row.id, from: row.from, ferret: ferrets[0] ?? '', ferrets }];
      }),
    // What decides which project holds a folder; when a project was last used does not.
    projectsRevision: async () => {
      const list = JSON.stringify(await registry.projects(), (key, value: unknown) =>
        key === 'lastActivity' ? undefined : value,
      );
      const revision = `${String(Math.floor(parts.nowMs() / PROJECTS_KNOWN_MS))} ${list}`;
      // A project that moved takes its work trees with it: the same folder may now belong to another Git directory.
      if (revision !== listed) repositories.forget();
      listed = revision;
      return revision;
    },
    projectsOf: async ferrets => await works.projectsOf(ferrets),
  });
  const reader = new ProjectNeedsReader({
    laneSet: async project => (await parts.service.laneSetsFor([project])).get(project) ?? null,
    waitingIn: async (project, lanes) => await parts.waiting.counts(project, lanes),
    waitingOne: async (project, lanes) => await parts.waiting.one(project, lanes),
    waitingAmong: async (project, lanes, ids) => await parts.waiting.among(project, lanes, ids),
    ownerAsks: async project => await owners.of(project),
    linkedTasks: async asks => await parts.links.tasksOf(asks),
  });
  return { reader, asksChanged: () => owners.invalidate() };
};
