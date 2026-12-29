import { describe, expect, it } from 'bun:test';
import { ferretTouch } from '../../../app/features/worktrees/ferret-touch.ts';
import { listAnswer, row } from './support/worktree-fixtures.ts';

const list = (...ids: readonly string[]) =>
  listAnswer('/work/a/.git', [
    row('/work/a', 'main', { ferrets: ids.map(id => ({ id, active: true, activity: 'idle' as const })) }),
  ]);

describe('which ferret changes a repository’s list can show', () => {
  it('a ferret that stands here always counts; one a later list did not name counts once', () => {
    const touch = ferretTouch();
    expect(touch.touches({ ferret: 'here', state: 'idle' })).toBe(true);
    expect(touch.touches({ ferret: 'away', state: 'working' })).toBe(true);
    touch.settle(touch.asked(), list('here'));
    expect(touch.touches({ ferret: 'here', state: 'working' })).toBe(true);
    expect(touch.touches({ ferret: 'away', state: 'idle' })).toBe(false);
    expect(touch.asked()).toEqual([]);
  });

  it('a start always counts: a new ferret, or one whose folder was moved here', () => {
    const touch = ferretTouch();
    touch.touches({ ferret: 'away', state: 'idle' });
    touch.settle(touch.asked(), list());
    expect(touch.touches({ ferret: 'away', state: 'idle' })).toBe(false);
    expect(touch.touches({ ferret: 'away', state: 'starting' })).toBe(true);
    touch.settle(touch.asked(), list('away'));
    expect(touch.touches({ ferret: 'away', state: 'idle' })).toBe(true);
  });

  it('a change that came after the read was sent is not settled by its answer', () => {
    const touch = ferretTouch();
    const asked = touch.asked();
    touch.touches({ ferret: 'late', state: 'working' });
    touch.settle(asked, list());
    expect(touch.asked()).toEqual(['late']);
    expect(touch.touches({ ferret: 'late', state: 'idle' })).toBe(true);
  });

  it('a list that could not say who stands where settles nothing', () => {
    const touch = ferretTouch();
    touch.touches({ ferret: 'a', state: 'idle' });
    touch.settle(touch.asked(), listAnswer('/work/a/.git', [row('/work/a', 'main', { ferrets: undefined })]));
    expect(touch.touches({ ferret: 'a', state: 'idle' })).toBe(true);
  });
});
