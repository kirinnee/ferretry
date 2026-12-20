/**
 * THE PROJECT-NEEDS READER, built over the board's own ports (`GET /v1/board/projects/:projectId/needs`): the lane pages of
 * the Find, the project's lane set, Asks' list of what waits on the owner, and the board's own answer for which project a
 * ferret works on. It lives in its own module so the plugin's shared wiring files do not grow for it.
 */
import type { AsksApiV2 } from '@ferretry/core-asks/contract/v2';
import { allRows } from './adapters/asks.ts';
import type { FindReader } from './find/index.ts';
import { type BoardService, ProjectNeedsReader } from './lib/board/index.ts';
import type { LaneSetService } from './lib/lanes/index.ts';

export const projectNeedsReader = (parts: {
  readonly service: Pick<BoardService, 'laneSetsFor'>;
  readonly find: Pick<FindReader, 'page'>;
  readonly lanes: Pick<LaneSetService, 'projectOf'>;
  readonly asks: Pick<AsksApiV2, 'find'>;
}): ProjectNeedsReader =>
  new ProjectNeedsReader({
    laneSet: async project => (await parts.service.laneSetsFor([project])).get(project) ?? null,
    lanePage: async query => await parts.find.page(query),
    // What waits on the owner right now: open, not snoozed, not resting on its ferret, and not a notice.
    ownerAsks: async () =>
      (await allRows(parts.asks, { in: 'me' })).flatMap(row =>
        row.waiting === 'owner' && row.type !== 'notice' && row.from !== undefined
          ? [{ ferret: row.from, id: row.id }]
          : [],
      ),
    projectOf: async ferret => await parts.lanes.projectOf(ferret),
  });
