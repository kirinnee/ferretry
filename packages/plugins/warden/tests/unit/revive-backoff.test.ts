import { describe, it } from 'bun:test';
import should from 'should';
import {
  REVIVE_MOVE_AT_CRASH,
  REVIVE_QUIET_RESET_MS,
  REVIVE_WAIT_CEILING_MS,
  REVIVE_WAIT_FIRST_MS,
  reviveStep,
  reviveStreak,
  reviveWaitMs,
} from '../../daemon/lib/revive-backoff.ts';

const NOW = Date.parse('2026-12-19T12:00:00.000Z');
const at = (msAgo: number): string => new Date(NOW - msAgo).toISOString();
const SECOND = 1000;
const MINUTE = 60 * SECOND;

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

describe('how many deaths in a row a ferret has had', () => {
  it('should count none for a ferret never revived', () => {
    // Act / Assert
    should(reviveStreak(undefined, 'work', NOW)).equal(0);
  });

  it('should count the revives that follow each other without a quiet 10 minutes between', () => {
    // Arrange: revived 8 minutes and 3 minutes ago; it died just now.
    const record = { revivedAt: at(3 * MINUTE), recent: [at(8 * MINUTE), at(3 * MINUTE)] };

    // Act / Assert
    should(reviveStreak(record, 'work', NOW)).equal(2);
  });

  it('should start over after a quiet 10 minutes', () => {
    // Arrange: the last revive was 11 minutes before the death.
    const record = { revivedAt: at(11 * MINUTE), recent: [at(12 * MINUTE), at(11 * MINUTE)] };

    // Act / Assert
    should(REVIVE_QUIET_RESET_MS).equal(10 * MINUTE);
    should(reviveStreak(record, 'work', NOW)).equal(0);
  });

  it('should cut the streak at a quiet stretch inside it', () => {
    // Arrange: two old revives, a quiet half hour, then one 2 minutes ago.
    const record = { revivedAt: at(2 * MINUTE), recent: [at(40 * MINUTE), at(35 * MINUTE), at(2 * MINUTE)] };

    // Act / Assert
    should(reviveStreak(record, 'work', NOW)).equal(1);
  });

  it('should read a document from before the hourly cap as its one revive', () => {
    // Act / Assert
    should(reviveStreak({ revivedAt: at(MINUTE) }, undefined, NOW)).equal(1);
  });

  it('should start a streak of its own on another login', () => {
    // Arrange: revived on `work`, now dead on `home`.
    const record = { revivedAt: at(MINUTE), recent: [at(2 * MINUTE), at(MINUTE)], login: 'work' };

    // Act / Assert
    should(reviveStreak(record, 'home', NOW)).equal(0);
    should(reviveStreak(record, 'work', NOW)).equal(2);
  });

  it('should not count a revive made after the death it is asked about', () => {
    // Arrange: the death is 5 minutes old, the revive 1 minute old (it answered this very death).
    const record = { revivedAt: at(MINUTE), recent: [at(MINUTE)] };

    // Act / Assert
    should(reviveStreak(record, 'work', NOW - 5 * MINUTE)).equal(0);
  });

  it('should skip a revive time that does not parse', () => {
    // Act / Assert
    should(reviveStreak({ revivedAt: 'never', recent: ['never'] }, 'work', NOW)).equal(0);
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
    const record = { revivedAt: at(2 * MINUTE), recent: [at(2 * MINUTE)], login: 'work' };

    // Act / Assert
    should(reviveStep(record, 'work', NOW - 19 * SECOND, NOW).kind).equal('wait');
    should(reviveStep(record, 'work', NOW - 20 * SECOND, NOW)).deepEqual({ kind: 'revive', crash: 2 });
  });

  it('should move on the third death in a row, after its 40 s', () => {
    // Arrange
    const record = { revivedAt: at(MINUTE), recent: [at(4 * MINUTE), at(MINUTE)], login: 'work' };

    // Act / Assert
    should(REVIVE_MOVE_AT_CRASH).equal(3);
    should(reviveStep(record, 'work', NOW - 39 * SECOND, NOW).kind).equal('wait');
    should(reviveStep(record, 'work', NOW - 40 * SECOND, NOW)).deepEqual({ kind: 'move', crash: 3 });
  });

  it('should revive in place when the ferret records no login to move from', () => {
    // Arrange
    const record = { revivedAt: at(2 * MINUTE), recent: [at(5 * MINUTE), at(2 * MINUTE)] };

    // Act / Assert
    should(reviveStep(record, undefined, NOW - MINUTE, NOW)).deepEqual({ kind: 'revive', crash: 3 });
  });

  it('should not move after a quiet stretch: one clean revive turns the count off', () => {
    // Arrange: two revives, then 20 quiet minutes, then a death.
    const record = { revivedAt: at(20 * MINUTE), recent: [at(25 * MINUTE), at(20 * MINUTE)], login: 'work' };

    // Act / Assert
    should(reviveStep(record, 'work', NOW - MINUTE, NOW)).deepEqual({ kind: 'revive', crash: 1 });
  });
});
