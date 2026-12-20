import { describe, expect, test } from 'bun:test';
import { lanesOfProject, WORK_LANES } from '../../contract/index.ts';
import { lanes } from '../support/board.ts';

describe('the lanes a project’s board reads', () => {
  test('are its own lane set’s, then every Work lane the set does not name', () => {
    const own = lanes();
    const read = lanesOfProject(own);

    expect(read.slice(0, own.lanes.length)).toEqual(own.lanes);
    expect(
      read.filter(lane => WORK_LANES.some(work => work.id === lane.id && !own.lanes.includes(lane as never))).length,
    ).toBe(WORK_LANES.filter(work => own.lanes.every(lane => lane.id !== work.id)).length);
    expect(read.some(lane => lane.id === 'proving' && lane.category === 'verify')).toBe(true);
  });

  test('are the nine Work lanes alone for a project with no lane set', () => {
    expect(lanesOfProject(null).map(lane => lane.id)).toEqual(WORK_LANES.map(lane => lane.id));
  });

  test('keep the project’s own lane where it shares an id with a Work lane', () => {
    const own = { ...lanes(), lanes: [{ id: 'done', name: 'Finished', category: 'closed' as const }] };

    const done = lanesOfProject(own as never).filter(lane => lane.id === 'done');

    expect(done).toEqual([own.lanes[0] as never]);
  });
});
