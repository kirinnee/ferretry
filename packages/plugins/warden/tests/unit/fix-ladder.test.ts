import { describe, it } from 'bun:test';
import should from 'should';
import {
  QUIET_RESET_MS,
  recordTry,
  RESTART_BUDGET,
  RESTART_WINDOW_MS,
  restartAllowed,
  restartsInWindow,
  waitAfterTries,
  waitLeftMs,
  withRestart,
} from '../../daemon/lib/fix-ladder.ts';

const NOW = Date.parse('2026-12-19T20:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

describe('the waits between tries', () => {
  it('should grow 10 s, 20 s, 40 s … and stop at five minutes', () => {
    // Act / Assert
    should([1, 2, 3, 4, 5, 6, 7, 40].map(waitAfterTries)).eql([
      10_000, 20_000, 40_000, 80_000, 160_000, 300_000, 300_000, 300_000,
    ]);
    should(waitAfterTries(0)).equal(0);
    should(waitAfterTries(Number.NaN)).equal(0);
  });

  it('should count tries, and start again after ten quiet minutes', () => {
    // Arrange
    const first = recordTry(undefined, NOW);

    // Act
    const second = recordTry(first, NOW + 30_000);
    const reset = recordTry(second, NOW + 30_000 + QUIET_RESET_MS);

    // Assert
    should(first).eql({ count: 1, lastAtMs: NOW });
    should(second.count).equal(2);
    should(reset).eql({ count: 1, lastAtMs: NOW + 30_000 + QUIET_RESET_MS });
  });

  it('should say how long a ferret is still to be left alone, and nothing after a quiet ten minutes', () => {
    // Arrange
    const tries = { count: 3, lastAtMs: NOW };

    // Act / Assert
    should(waitLeftMs(undefined, NOW)).equal(0);
    should(waitLeftMs(tries, NOW)).equal(40_000);
    should(waitLeftMs(tries, NOW + 15_000)).equal(25_000);
    should(waitLeftMs(tries, NOW + 40_000)).equal(0);
    should(waitLeftMs({ count: 9, lastAtMs: NOW }, NOW + QUIET_RESET_MS)).equal(0);
  });
});

describe('the restart budget', () => {
  it('should allow three restarts in thirty minutes and refuse a fourth', () => {
    // Act / Assert
    should(restartAllowed(undefined, NOW)).be.true();
    should(restartAllowed([ago(25), ago(10)], NOW)).be.true();
    should(RESTART_BUDGET).equal(3);
    should(restartAllowed([ago(25), ago(10), ago(1)], NOW)).be.false();
  });

  it('should count only the restarts inside the window, and keep a stamp it cannot read as counted', () => {
    // Act / Assert
    should(restartsInWindow([ago(31), ago(29), 'sometime'], NOW)).eql([ago(29), 'sometime']);
    should(restartsInWindow(undefined, NOW)).eql([]);
    should(RESTART_WINDOW_MS).equal(30 * 60_000);
  });

  it('should add one restart and drop the ones that left the window', () => {
    // Act / Assert
    should(withRestart([ago(40), ago(5)], NOW)).eql([ago(5), ago(0)]);
    should(withRestart(undefined, NOW)).eql([ago(0)]);
  });
});
