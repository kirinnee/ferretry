/** Two corners of a join that no other row reaches: a ferret that runs again after its task was joined, and a task that left the store. */
import { describe, expect, test } from 'bun:test';
import type { TaskId } from '../../../contract/index.ts';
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
    w.store.cards.delete('F8' as never);

    await w.merges.runsAgain('child');

    expect([w.told, w.warnings]).toEqual([[], []]);
  });
});

describe('a task that was joined into another one and has left the store since', () => {
  test('is left out of what the other task came from, with no crash', async () => {
    const w = joinWorld([task('F8'), task('F2')]);
    await w.join('F8', 'F2');
    w.store.cards.delete('F8' as never);

    const told = (await w.merges.told({ card: w.get('F2') as never })).card;

    expect(told.joinedFrom ?? []).toEqual([]);
  });

  test('one that is there but cannot be read is left out too, and the others of that task are told', async () => {
    const w = joinWorld([task('F8'), task('F9'), task('F2')]);
    await w.join(['F8', 'F9'], 'F2');
    const many = w.store.many.bind(w.store);
    // The store leaves out a row it cannot read; the record of its join stands.
    w.store.many = async ids => (await many(ids)).filter(each => each.id !== 'F8');

    const told = (await w.merges.told({ card: w.get('F2') as never })).card;

    expect(told.joinedFrom?.map(each => each.id as string)).toEqual(['F9']);
    expect(w.warnings).toEqual([]);
  });
});

describe('more than one ferret stands on the task that is joined', () => {
  test('all of them go along, and all of them stand on it again after the undo; each anchor as it was', async () => {
    const w = joinWorld([task('F8'), task('F2')]);
    const F8 = { id: 'F8' as TaskId };
    const at = async (ferret: string) =>
      [await w.focus.focusOf(ferret), await w.focus.anchorOf(ferret)].map(each => each?.id);
    await w.focus.setFocus('worker', F8);
    await w.focus.setFocus('child', F8, undefined, { anchor: true });

    await w.join('F8', 'F2');
    expect([await at('child'), await at('worker')]).toEqual([
      ['F2', 'F2'],
      ['F2', undefined],
    ]);
    expect((await w.records.of(F8.id))?.record).toMatchObject({ on: ['child', 'worker'], anchored: ['child'] });

    await w.undo('F8');
    expect([await at('child'), await at('worker')]).toEqual([
      ['F8', 'F8'],
      ['F8', undefined],
    ]);
  });
});
