import { describe, it } from 'bun:test';
import should from 'should';
import {
  defaultSessionResumeSettings as SETTINGS,
  retryDelayMs,
} from '../../../../../daemon/lib/session/resume/index.ts';
describe('retry backoff', () => {
  it('should double from the base for each attempt', () => {
    // Act
    const actual = [1, 2, 3, 4].map(attempt => retryDelayMs(attempt, SETTINGS));

    // Assert
    should(actual).deepEqual([2_000, 4_000, 8_000, 16_000]);
  });

  it('should clamp at the ceiling rather than doubling into days', () => {
    // Arrange — uncapped doubling reaches days by the twentieth attempt, which parks the session
    // in `retrying` forever without ever reporting it failed.
    const attempts = [20, 200, 5_000];

    // Act
    const actual = attempts.map(attempt => retryDelayMs(attempt, SETTINGS));

    // Assert
    should(actual).deepEqual([SETTINGS.retryBackoffMaxMs, SETTINGS.retryBackoffMaxMs, SETTINGS.retryBackoffMaxMs]);
    should(actual.every(delay => Number.isFinite(delay))).be.true();
  });

  it('should fall back to the base for a non-positive attempt', () => {
    // Act
    const actual = [0, -3].map(attempt => retryDelayMs(attempt, SETTINGS));

    // Assert
    should(actual).deepEqual([SETTINGS.retryBackoffBaseMs, SETTINGS.retryBackoffBaseMs]);
  });
});
