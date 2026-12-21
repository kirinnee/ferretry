import { describe, it } from 'bun:test';
import should from 'should';
import { type LadderLook, ladderRows, type WardenRuntimeState } from '../../daemon/lib/index.ts';

const at = '2026-12-19T10:00:00.000Z';
const state = (episodes: WardenRuntimeState['recoveryEpisodes']): WardenRuntimeState => ({
  recoveryEpisodes: episodes,
});
const allow = () => true;

describe('the ladder rows the status route reads', () => {
  it.each(['login_waiting', 'login_lapsed', 'login_ended', 'login_renewed'] as const)(
    'should show current %s ahead of an old interrupt',
    step => {
      const held = state({ a: { episode: at, at, launch: 'L1', phase: 'pressed' } });
      should(ladderRows(held, ['a'], () => ({ step }), allow)).deepEqual([{ ferret: 'a', step }]);
    },
  );
  it('should say "interrupted" for an episode whose Escape was confirmed, with the time it was pressed', () => {
    // Arrange
    const held = state({
      a: { episode: at, at, launch: 'L1', phase: 'pressed', pressedAt: '2026-12-19T10:01:00.000Z' },
    });

    // Act
    const rows = ladderRows(held, [], () => undefined, allow);

    // Assert
    should(rows).deepEqual([{ ferret: 'a', step: 'interrupted', since: '2026-12-19T10:01:00.000Z' }]);
  });

  it.each(['intended', 'stop-requested', 'stopped'] as const)(
    'should say no step for an episode in the %s phase: Escape was not confirmed, or the ferret is being stopped',
    phase => {
      should(
        ladderRows(state({ a: { episode: at, at, launch: 'L1', phase } }), ['a'], () => undefined, allow),
      ).deepEqual([]);
    },
  );

  it('should take the monitor’s step for a ferret on no durable episode, and leave the others out', () => {
    // Arrange
    const looks: Record<string, LadderLook> = {
      a: { step: 'checking', since: at },
      b: { step: 'nudged' },
    };

    // Act
    const rows = ladderRows(state(undefined), ['a', 'b', 'c'], id => looks[id], allow);

    // Assert
    should(rows).deepEqual([
      { ferret: 'a', step: 'checking', since: at },
      { ferret: 'b', step: 'nudged' },
    ]);
  });

  it('should let the higher, durable step win over the monitor’s', () => {
    // Arrange
    const held = state({ a: { episode: at, at, launch: 'L1', phase: 'pressed' } });

    // Act
    const rows = ladderRows(held, ['a'], () => ({ step: 'nudged', since: at }), allow);

    // Assert
    should(rows).deepEqual([{ ferret: 'a', step: 'interrupted' }]);
  });

  it('should show a reader only the ferrets it may read', () => {
    // Arrange
    const held = state({
      mine: { episode: at, at, launch: 'L1', phase: 'pressed' },
      theirs: { episode: at, at, launch: 'L1', phase: 'pressed' },
    });
    const mayRead = (id: string) => id === 'mine' || id === 'mine-too';

    // Act
    const rows = ladderRows(held, ['mine-too', 'not-mine'], () => ({ step: 'checking' }), mayRead);

    // Assert
    should(rows.map(row => row.ferret)).deepEqual(['mine', 'mine-too']);
  });
});
