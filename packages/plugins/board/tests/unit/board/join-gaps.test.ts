/** Two corners of a join that no other row reaches: a ferret that runs again after its task was joined, and a task that left the store. */
import { describe, expect, test } from 'bun:test';
import { joinWorld, task } from '../../support/merge.ts';

describe('a ferret that runs again after its task was joined', () => {
  test('hears it once on its way back; a stranger hears nothing', async () => {
    const w = joinWorld([task('F8', { assignee: 'child' }), task('F2')]);
    await w.join('F8', 'F2');
    w.told.length = 0;

    await w.merges.runsAgain('stranger');
    expect(w.told).toEqual([]);

    await w.merges.runsAgain('child');
    expect(w.told).toHaveLength(1);
    expect(w.told[0]?.ferret).toBe('child');
    expect(w.told[0]?.text).toStartWith('&F8 was joined into &F2: go on there.');
    expect(w.told[0]?.text).toEndWith('Read it first: fy task show F2');
    expect(w.told[0]?.key).toStartWith('joined.F8.');
  });

  test('hears nothing of a join that was taken back since', async () => {
    const w = joinWorld([task('F8', { assignee: 'child' }), task('F2')]);
    await w.join('F8', 'F2');
    await w.undo('F8');
    w.told.length = 0;

    await w.merges.runsAgain('child');

    expect(w.told).toEqual([]);
  });

  test('a join whose old task is gone from the store says nothing and breaks nothing', async () => {
    const w = joinWorld([task('F8', { assignee: 'child' }), task('F2')]);
    await w.join('F8', 'F2');
    w.told.length = 0;
    const get = w.store.get.bind(w.store);
    Object.assign(w.store, { get: async (id: never) => (id === 'F8' ? undefined : await get(id)) });

    await w.merges.runsAgain('child');

    expect([w.told, w.warnings]).toEqual([[], []]);
  });
});

describe('a task that was joined into another one and has left the store since', () => {
  test('is left out of what the other task came from, with no crash', async () => {
    const w = joinWorld([task('F8'), task('F2')]);
    await w.join('F8', 'F2');
    const many = w.store.many.bind(w.store);
    Object.assign(w.store, { many: async (ids: never[]) => (await many(ids)).filter(each => each.id !== 'F8') });

    const told = (await w.merges.told({ card: w.get('F2') as never })).card;

    expect(told.joinedFrom ?? []).toEqual([]);
  });
});
