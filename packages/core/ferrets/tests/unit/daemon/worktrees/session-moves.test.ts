import { describe, it } from 'bun:test';
import should from 'should';
import { sessionsAfterMoves } from '../../../../daemon/lib/worktrees/session-moves.ts';

describe('a live ferret’s recorded folder after a project folder moved', () => {
  const sessions = [
    { id: 'in', cwd: '/work/app/.worktrees/x' },
    { id: 'out', cwd: '/work/other' },
  ];
  it('should be carried to the new folder, and only when it was under the old one', () => {
    should(sessionsAfterMoves(sessions, [{ from: '/work/app', to: '/moved/app' }])).eql([
      { id: 'in', cwd: '/moved/app/.worktrees/x' },
      { id: 'out', cwd: '/work/other' },
    ]);
  });
  it('should follow moves in the order they happened', () => {
    should(
      sessionsAfterMoves(sessions, [
        { from: '/work/app', to: '/moved/app' },
        { from: '/moved', to: '/final' },
      ])?.[0]?.cwd,
    ).equal('/final/app/.worktrees/x');
  });
  it('should leave what it was given alone when nothing moved or nothing could be read', () => {
    should(sessionsAfterMoves(sessions, [])).equal(sessions);
    should(sessionsAfterMoves(undefined, [{ from: '/a', to: '/b' }])).be.undefined();
  });
});
