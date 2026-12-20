/**
 * THE PROJECT-NEEDS READER, built over the board's own parts (`GET /v1/board/projects/:projectId/needs`): the store's indexed
 * lane counts, one page of a lane, Asks' list of what waits on the owner (read once per Asks change, shared by every project),
 * the board's ferret facts (a ferret's stamped project, never a folder) and Asks' link from an ask to its task. It lives in
 * its own module so the plugin's shared wiring files do not grow for it.
 */
import { ferretsOfAsk } from '@ferretry/core-asks/contract/v2';
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { allRows } from './adapters/asks.ts';
import type { FerretsProjectFacts } from './adapters/lanes/ferret-facts.ts';
import type { FindReader } from './find/index.ts';
import {
  type BoardService,
  type BoardStore,
  OwnerAsksByProject,
  ProjectNeedsReader,
  type TaskAskLinks,
} from './lib/board/index.ts';

export interface ProjectNeedsWiring {
  readonly reader: ProjectNeedsReader;
  /** Asks changed: the owner's asks are read again for the next caller. */
  readonly asksChanged: () => void;
}

export const projectNeeds = (parts: {
  readonly service: Pick<BoardService, 'laneSetsFor'>;
  readonly store: Pick<BoardStore, 'laneCounts' | 'snoozedCounts' | 'many'>;
  readonly find: Pick<FindReader, 'page'>;
  readonly asks: Pick<AsksApiV2, 'find'>;
  readonly facts: Pick<FerretsProjectFacts, 'read'>;
  readonly links: Pick<TaskAskLinks, 'tasksOf'>;
  readonly nowMs: () => number;
}): ProjectNeedsWiring => {
  const owners = new OwnerAsksByProject({
    // What waits on the owner right now: open, not snoozed, not resting on its ferret, and not a notice.
    rows: async () =>
      (await allRows(parts.asks, { in: 'me' })).flatMap(row => {
        if (row.waiting !== 'owner' || row.type === 'notice') return [];
        const ferrets = ferretsOfAsk(row);
        return [{ id: row.id, from: row.from, ferret: ferrets[0] ?? '', ferrets }];
      }),
    stampedProject: async ferret => (await parts.facts.read(ferret))?.projectId,
  });
  const reader = new ProjectNeedsReader({
    laneSet: async project => (await parts.service.laneSetsFor([project])).get(project) ?? null,
    laneCounts: async project => await parts.store.laneCounts(project),
    snoozedCounts: async project => await parts.store.snoozedCounts(project, parts.nowMs()),
    lanePage: async query => await parts.find.page(query),
    ownerAsks: async project => await owners.of(project),
    linkedTasks: async asks => await parts.links.tasksOf(asks),
    tasks: async ids => await parts.store.many(ids),
    nowMs: parts.nowMs,
  });
  return { reader, asksChanged: () => owners.invalidate() };
};
