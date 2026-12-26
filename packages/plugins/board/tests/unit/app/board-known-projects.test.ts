import { describe, expect, it } from 'bun:test';
import { WORK_LANES } from '../../../contract/index.ts';
import { withKnownProjects } from '../../../app/lib/board-known-projects.ts';
import { type BoardModel, laneKeyOf } from '../../../app/lib/board-model.ts';
import { PROJECT, laptop } from './board-support.ts';

const EMPTY = { groups: [], cards: [] } as unknown as BoardModel;
const [READ, UNREAD] = WORK_LANES.filter(lane => lane.category !== 'closed').map(lane => lane.id) as [string, string];
const key = laneKeyOf(PROJECT, READ);
const numbers = new Map([
  [READ, 3],
  [UNREAD, 2],
]);

/** The lanes of the one project, its tasks not among the cards yet, as a phone reads them. */
const lanes = (moreLanes: ReadonlySet<string>, state: 'open' | 'dropped' = 'open') =>
  withKnownProjects(
    EMPTY,
    [
      {
        ...laptop,
        name: 'laptop',
        listed: [PROJECT],
        lanes: { laneCounts: new Map([[PROJECT, numbers]]), moreLanes, readLanes: new Set([key]) } as never,
      },
    ],
    { machine: null, project: null, state },
    true,
  ).groups[0]?.lanes;
const numberOf = (moreLanes: ReadonlySet<string>, id: string) => {
  const lane = lanes(moreLanes)?.find(each => each.id === id);
  return { total: lane?.total, more: lane?.more };
};

describe('a project none of whose tasks was read', () => {
  it('should say the number of a lane that was not read, and of a read lane only what another page still holds', () => {
    expect(numberOf(new Set(), UNREAD)).toEqual({ total: 2, more: false });
    expect(numberOf(new Set(), READ)).toEqual({ total: 0, more: false });
    expect(numberOf(new Set([key]), READ)).toEqual({ total: 3, more: true });
  });

  it('should count nothing among the dropped tasks: the numbers of a machine leave those out', () => {
    expect(lanes(new Set([key]), 'dropped')?.map(lane => lane.total)).toEqual(WORK_LANES.map(() => 0));
  });
});
