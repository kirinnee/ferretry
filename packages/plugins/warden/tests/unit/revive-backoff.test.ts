import { describe, it } from 'bun:test';
import should from 'should';
import {
  REVIVE_MOVE_AT_CRASH,
  REVIVE_QUIET_RESET_MS,
  REVIVE_STREAK_KEPT,
  REVIVE_WAIT_CEILING_MS,
  REVIVE_WAIT_FIRST_MS,
  reviveStep,
  reviveStreak,
  reviveWaitMs,
  withRevive,
} from '../../daemon/lib/revive-backoff.ts';

const NOW = Date.parse('2026-12-19T12:00:00.000Z');
const at = (msAgo: number): string => new Date(NOW - msAgo).toISOString();
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const streakOf = (login: string | undefined, ...msAgo: number[]) => ({
  streak: { ...(login === undefined ? {} : { login }), times: msAgo.map(at) },
});

describe('how long a ferret that keeps dying waits', () => {
  it('should wait 10 s, then 20 s, then 40 s, doubling each time', () => {
    // Act
    const waits = [1, 2, 3, 4].map(reviveWaitMs);

    // Assert
    should(waits).deepEqual([10 * SECOND, 20 * SECOND, 40 * SECOND, 80 * SECOND]);
    should(waits[0]).equal(REVIVE_WAIT_FIRST_MS);
  });

  it('should never wait longer than 5 minutes, however many deaths in a row', () => {
    // Act / Assert
    should(reviveWaitMs(7)).equal(REVIVE_WAIT_CEILING_MS);
    should(reviveWaitMs(500)).equal(REVIVE_WAIT_CEILING_MS);
  });

  it('should wait nothing for a count that is not a death', () => {
    // Act / Assert
    should(reviveWaitMs(0)).equal(0);
    should(reviveWaitMs(-1)).equal(0);
    should(reviveWaitMs(Number.NaN)).equal(0);
  });
});

describe('how many deaths in a row a ferret has had on its login', () => {
  it('should count none for a ferret never revived, or one with no streak kept', () => {
    // Act / Assert
    should(reviveStreak(undefined, 'work', NOW)).equal(0);
    should(reviveStreak({}, 'work', NOW)).equal(0);
  });

  it('should count the revives that follow each other without a quiet 10 minutes between', () => {
    // Arrange: revived 8 minutes and 3 minutes ago; it died just now.
    const record = streakOf('work', 8 * MINUTE, 3 * MINUTE);

    // Act / Assert
    should(reviveStreak(record, 'work', NOW)).equal(2);
  });

  it('should start over after a quiet 10 minutes', () => {
    // Arrange: the last revive was 11 minutes before the death.
    const record = streakOf('work', 12 * MINUTE, 11 * MINUTE);

    // Act / Assert
    should(REVIVE_QUIET_RESET_MS).equal(10 * MINUTE);
    should(reviveStreak(record, 'work', NOW)).equal(0);
  });

  it('should cut the streak at a quiet stretch inside it', () => {
    // Arrange: two old revives, a quiet half hour, then one 2 minutes ago.
    const record = streakOf('work', 40 * MINUTE, 35 * MINUTE, 2 * MINUTE);

    // Act / Assert
    should(reviveStreak(record, 'work', NOW)).equal(1);
  });

  it('should start a streak of its own on another login', () => {
    // Arrange: revived twice on `work`, now dead on `home`.
    const record = streakOf('work', 2 * MINUTE, MINUTE);

    // Act / Assert
    should(reviveStreak(record, 'home', NOW)).equal(0);
    should(reviveStreak(record, 'work', NOW)).equal(2);
  });

  it('should read a ferret whose record names no login as one login of its own', () => {
    // Act / Assert
    should(reviveStreak(streakOf(undefined, MINUTE), undefined, NOW)).equal(1);
    should(reviveStreak(streakOf(undefined, MINUTE), 'work', NOW)).equal(0);
    should(reviveStreak(streakOf('work', MINUTE), undefined, NOW)).equal(0);
  });

  it('should not count a revive made after the death it is asked about', () => {
    // Arrange: the death is 5 minutes old, the revive 1 minute old (it answered this very death).
    const record = streakOf('work', MINUTE);

    // Act / Assert
    should(reviveStreak(record, 'work', NOW - 5 * MINUTE)).equal(0);
  });

  it('should skip a revive time that does not parse', () => {
    // Act / Assert
    should(reviveStreak({ streak: { login: 'work', times: ['never'] } }, 'work', NOW)).equal(0);
  });
});

describe('the streak a revive leaves behind', () => {
  it('should carry on the same login, oldest first', () => {
    // Act
    const next = withRevive(streakOf('work', 5 * MINUTE).streak, 'work', at(0));

    // Assert
    should(next).deepEqual({ login: 'work', times: [at(5 * MINUTE), at(0)] });
  });

  it('should start over at one on another login, so a move forgets the old login’s deaths', () => {
    // Act
    const next = withRevive(streakOf('work', 5 * MINUTE, 3 * MINUTE).streak, 'home', at(0));

    // Assert
    should(next).deepEqual({ login: 'home', times: [at(0)] });
  });

  it('should start a streak where there was none, and name no login when the record names none', () => {
    // Act / Assert
    should(withRevive(undefined, undefined, at(0))).deepEqual({ times: [at(0)] });
    should(withRevive(streakOf(undefined, MINUTE).streak, undefined, at(0)).times).have.length(2);
  });

  it('should keep only the latest few revives', () => {
    // Arrange
    let streak = withRevive(undefined, 'work', at(100 * MINUTE));
    for (let minute = 99; minute >= 0; minute--) streak = withRevive(streak, 'work', at(minute * MINUTE));

    // Act / Assert
    should(streak.times).have.length(REVIVE_STREAK_KEPT);
    should(streak.times.at(-1)).equal(at(0));
  });
});

describe('what a death does next', () => {
  it('should wait 10 s after a first death, and say when it is due', () => {
    // Act
    const step = reviveStep(undefined, 'work', NOW - 4 * SECOND, NOW);

    // Assert
    should(step).deepEqual({ kind: 'wait', dueMs: NOW + 6 * SECOND });
  });

  it('should revive a first death once its 10 s are up', () => {
    // Act / Assert
    should(reviveStep(undefined, 'work', NOW - 10 * SECOND, NOW)).deepEqual({ kind: 'revive', crash: 1 });
  });

  it('should wait 20 s after a second death in a row', () => {
    // Arrange
    const record = streakOf('work', 2 * MINUTE);

    // Act / Assert
    should(reviveStep(record, 'work', NOW - 19 * SECOND, NOW).kind).equal('wait');
    should(reviveStep(record, 'work', NOW - 20 * SECOND, NOW)).deepEqual({ kind: 'revive', crash: 2 });
  });

  it('should move on the third death in a row, after its 40 s', () => {
    // Arrange
    const record = streakOf('work', 4 * MINUTE, MINUTE);

    // Act / Assert
    should(REVIVE_MOVE_AT_CRASH).equal(3);
    should(reviveStep(record, 'work', NOW - 39 * SECOND, NOW).kind).equal('wait');
    should(reviveStep(record, 'work', NOW - 40 * SECOND, NOW)).deepEqual({ kind: 'move', crash: 3 });
  });

  it('should revive in place when the ferret records no login to move from', () => {
    // Arrange
    const record = streakOf(undefined, 5 * MINUTE, 2 * MINUTE);

    // Act / Assert
    should(reviveStep(record, undefined, NOW - MINUTE, NOW)).deepEqual({ kind: 'revive', crash: 3 });
  });

  it('should not move after a quiet stretch: one clean revive turns the count off', () => {
    // Arrange: two revives, then 20 quiet minutes, then a death.
    const record = streakOf('work', 25 * MINUTE, 20 * MINUTE);

    // Act / Assert
    should(reviveStep(record, 'work', NOW - MINUTE, NOW)).deepEqual({ kind: 'revive', crash: 1 });
  });

  it('should not move on the second death on B after a revive on A and a revive on B', () => {
    // Arrange: revived on A 6 minutes ago, moved, revived once on B 2 minutes ago, dead on B: that is B's second death.
    const record = streakOf('B', 2 * MINUTE);

    // Act / Assert
    should(reviveStep(record, 'B', NOW - MINUTE, NOW)).deepEqual({ kind: 'revive', crash: 2 });
  });
});
