import { describe, it } from 'bun:test';
import should from 'should';
import { quotaOf, quotaReason, shortInstant } from '../../../daemon/lib/quota.ts';
import { credential } from './support.ts';

const NOW = '2026-10-22T12:00:00.000Z';

describe('quotaOf', () => {
  it('should read no credential, and a credential nobody measured, as unknown — never full or empty', () => {
    // Act
    const none = quotaOf(undefined, NOW);
    const unmeasured = quotaOf(credential('a'), NOW);

    // Assert
    should(none).deepEqual({ state: 'unknown', windows: [], summary: 'not measured' });
    should(unmeasured).deepEqual({ state: 'unknown', windows: [], summary: 'not measured' });
  });

  it('should band by the tightest window and word it as the app does', () => {
    // Arrange
    const usage = (fiveHour: number, weekly: number) =>
      credential('a', {
        usage: {
          fiveHour: { usedPercent: fiveHour, resetsAt: '2026-10-22T18:00:00.000Z' },
          weekly: { usedPercent: weekly, resetsAt: '2026-10-25T00:00:00.000Z' },
          at: '2026-10-22T11:00:00.000Z',
        },
      });

    // Act
    const plenty = quotaOf(usage(2, 46), NOW);
    const some = quotaOf(usage(10, 60), NOW);
    const low = quotaOf(usage(10, 91), NOW);

    // Assert
    should(plenty).deepEqual({
      state: 'plenty',
      leftPercent: 54,
      tightest: 'week',
      windows: [
        { label: '5h', usedPercent: 2, leftPercent: 98, resetsAt: '2026-10-22T18:00:00.000Z' },
        { label: 'week', usedPercent: 46, leftPercent: 54, resetsAt: '2026-10-25T00:00:00.000Z' },
      ],
      measuredAt: '2026-10-22T11:00:00.000Z',
      summary: '5h 2% · wk 46%',
    });
    should(some.state).equal('some');
    should(low.state).equal('low');
    should(low.leftPercent).equal(9);
  });

  it('should read a full window as exhausted until it resets, and fresh once its reset time has passed', () => {
    // Arrange
    const full = credential('a', {
      usage: { fiveHour: { usedPercent: 100, resetsAt: '2026-10-22T18:00:00.000Z' }, weekly: { usedPercent: 40 } },
    });

    // Act
    const before = quotaOf(full, NOW);
    const after = quotaOf(full, '2026-10-22T18:00:01.000Z');

    // Assert
    should(before.state).equal('exhausted');
    should(before.summary).equal('out of quota until 18:00Z');
    should(after.state).equal('plenty');
    should(after.windows[0]).deepEqual({ label: '5h', usedPercent: 0, leftPercent: 100, reset: true });
  });

  it('should assume no reset without a time to judge it by', () => {
    // Arrange
    const full = credential('a', {
      usage: { fiveHour: { usedPercent: 100, resetsAt: '2000-01-01T00:00:00.000Z' }, weekly: {} },
    });

    // Act + Assert
    should(quotaOf(full, undefined).state).equal('exhausted');
  });

  it("should hold the provider's own no until a window it reported has reset, and add its other windows once", () => {
    // Arrange
    const provider = (resetsAt: string) =>
      credential('a', {
        usage: {
          fiveHour: {},
          weekly: {},
          provider: {
            windows: [
              { label: '5h', usedPercent: 30 },
              { label: 'month', usedPercent: 100, resetsAt },
            ],
            exhausted: true,
            at: '2026-10-22T11:00:00.000Z',
          },
        },
      });

    // Act
    const held = quotaOf(provider('2026-11-01T00:00:00.000Z'), NOW);
    const lifted = quotaOf(provider('2026-10-22T06:00:00.000Z'), NOW);

    // Assert
    should(held.state).equal('exhausted');
    should(held.summary).equal('out of quota until Nov 1 00:00Z');
    should(held.windows.map(window => window.label)).deepEqual(['5h', 'month']);
    should(held.measuredAt).equal('2026-10-22T11:00:00.000Z');
    should(lifted.state).equal('plenty');
    should(lifted.summary).equal('5h 30% · mo 0%');
  });

  it('should word an exhaustion with no reset time plainly', () => {
    // Arrange
    const full = credential('a', { usage: { fiveHour: {}, weekly: { usedPercent: 120 } } });

    // Act + Assert
    should(quotaOf(full, NOW)).deepEqual({
      state: 'exhausted',
      leftPercent: 0,
      tightest: 'week',
      windows: [{ label: 'week', usedPercent: 120, leftPercent: 0 }],
      summary: 'out of quota',
    });
  });
});

describe('quotaReason', () => {
  it('should name the runtime and its tightest window, with its reset', () => {
    // Arrange
    const quota = quotaOf(
      credential('a', {
        usage: { fiveHour: { usedPercent: 10 }, weekly: { usedPercent: 91, resetsAt: '2026-10-22T18:00:00.000Z' } },
      }),
      NOW,
    );

    // Act + Assert
    should(quotaReason('claude-kirin', quota, NOW)).equal('claude-kirin, 91% of the week used, resets 18:00Z');
    should(quotaReason('claude-x', { state: 'unknown', windows: [], summary: 'not measured' })).equal(
      'claude-x, not measured',
    );
  });
});

describe('shortInstant', () => {
  it('should give the time alone for today, the day too for another, and an unreadable instant as it is', () => {
    // Assert
    should(shortInstant('2026-10-22T18:00:00.000Z', NOW)).equal('18:00Z');
    should(shortInstant('2026-10-23T08:05:00.000Z', NOW)).equal('Oct 23 08:05Z');
    should(shortInstant('soon', NOW)).equal('soon');
  });
});

describe('quotaOf with a limit a pane proved', () => {
  it('should call the login exhausted until the reset, and say why', () => {
    // Act
    const quota = quotaOf(credential('a'), NOW, {
      notice: 'n',
      spend: true,
      retryAt: Date.parse('2026-11-01T00:00:00.000Z'),
    });

    // Assert
    should(quota.state).equal('exhausted');
    should(quota.summary).startWith('hit its spend limit until');
  });

  it('should call a limit with no time exhausted, and ignore one that has already reset', () => {
    // Act
    const open = quotaOf(credential('a'), NOW, { notice: 'n', spend: false });
    const over = quotaOf(credential('a'), NOW, {
      notice: 'n',
      spend: true,
      retryAt: Date.parse('2026-10-22T11:00:00.000Z'),
    });

    // Assert
    should(open.state).equal('exhausted');
    should(open.summary).equal('hit its usage limit');
    should(over.state).equal('unknown');
  });
});

describe('quotaOf with a limit that has no time and a login that may have room again', () => {
  // Claude's limit names no reset time. A ferret that sits at it after the reset, without going on, must not keep the
  // whole login "exhausted": it gives way once the login's windows show room in a reading taken AFTER the limit began.
  const SINCE = Date.parse('2026-10-22T09:00:00.000Z');
  const open = { notice: 'You hit your limit', spend: false, since: SINCE };
  const reading = (at: string, fiveHour: number, weekly: number, resets: { five?: string; week?: string } = {}) =>
    credential('a', {
      usage: {
        at,
        fiveHour: { usedPercent: fiveHour, resetsAt: resets.five ?? '2026-10-22T18:00:00.000Z' },
        weekly: { usedPercent: weekly, resetsAt: resets.week ?? '2026-10-25T00:00:00.000Z' },
      },
    });
  const after = '2026-10-22T10:00:00.000Z';
  const before = '2026-10-22T08:00:00.000Z';

  it('should hold on a reading taken BEFORE the limit, even one that shows room: an older reading never beats it', () => {
    should(quotaOf(reading(before, 10, 20), NOW, open)).match({ state: 'exhausted', summary: 'hit its usage limit' });
  });

  it('should hold on a newer reading that is at 100 %, and offer the login again on a newer one with room', () => {
    should(quotaOf(reading(after, 100, 30), NOW, open).state).equal('exhausted');
    should(quotaOf(reading(after, 10, 20), NOW, open).state).equal('plenty');
  });

  it('should count a newer reading as room only at 90 % used or less: 99 % lags or is rounded, 91 % is not room', () => {
    should(quotaOf(reading(after, 99, 20), NOW, open).state).equal('exhausted');
    should(quotaOf(reading(after, 91, 20), NOW, open).state).equal('exhausted');
    should(quotaOf(reading(after, 90, 90), NOW, open).state).equal('low');
  });

  it('should need EVERY whole-login window to show room, not just the 5h or the week', () => {
    should(quotaOf(reading(after, 10, 99), NOW, open).state).equal('exhausted');
    should(quotaOf(reading(after, 99, 10), NOW, open).state).equal('exhausted');
  });

  it('should offer the login when its windows have RESET since the limit began, though the ferret still stands', () => {
    // An older reading, but both resets lie after the limit and have passed: that is not a reading, it is the clock.
    const reset = reading(before, 100, 100, { five: '2026-10-22T10:00:00.000Z', week: '2026-10-22T11:00:00.000Z' });
    should(quotaOf(reset, NOW, open).state).equal('plenty');
    // A weekly reset passed, the 5h window showing room in a newer reading.
    const weekly = reading(after, 10, 100, { week: '2026-10-22T10:30:00.000Z' });
    should(quotaOf(weekly, NOW, open).state).equal('plenty');
  });

  it('should not count a reset from BEFORE the limit began, nor one still ahead', () => {
    should(
      quotaOf(
        reading(before, 100, 100, { five: '2026-10-22T08:30:00.000Z', week: '2026-10-22T08:30:00.000Z' }),
        NOW,
        open,
      ).state,
    ).equal('exhausted');
    should(quotaOf(reading(before, 100, 100), NOW, open).state).equal('exhausted');
  });

  it('should hold when the daemon restarted: the older reading does not win until a reading after stateAt', () => {
    // The ferret's stateAt was written again at the restart (11:00), after the reading of 10:00 that showed room.
    const restarted = { ...open, since: Date.parse('2026-10-22T11:00:00.000Z') };
    should(quotaOf(reading(after, 10, 20), NOW, restarted).state).equal('exhausted');
    should(quotaOf(reading('2026-10-22T11:30:00.000Z', 10, 20), NOW, restarted).state).equal('plenty');
  });

  it('should hold with no reading at all, with a window that has no share to judge, and when the clock is unknown', () => {
    should(quotaOf(credential('a'), NOW, open).state).equal('exhausted');
    const noShare = credential('a', {
      usage: { at: after, fiveHour: { usedPercent: 10 }, weekly: { resetsAt: '2026-10-25T00:00:00.000Z' } },
    });
    should(quotaOf(noShare, NOW, open).state).equal('exhausted');
    should(quotaOf(reading(after, 10, 20), undefined, open).state).equal('exhausted');
  });

  it('should hold a limit whose start nobody knows, as a row of the Usage feed is', () => {
    should(quotaOf(reading(after, 10, 20), NOW, { notice: 'n', spend: false }).state).equal('exhausted');
  });

  it('should hold a spend limit, and one with a time, whatever a newer reading says', () => {
    should(quotaOf(reading(after, 10, 20), NOW, { ...open, spend: true }).state).equal('exhausted');
    should(quotaOf(reading(after, 10, 20), NOW, { ...open, retryAt: Date.parse(NOW) + 3_600_000 }).state).equal(
      'exhausted',
    );
  });

  it('should read the reading the provider took when the login has no stamp of its own', () => {
    const provider = credential('a', {
      usage: {
        fiveHour: { usedPercent: 10 },
        weekly: { usedPercent: 20 },
        provider: { at: after, windows: [{ label: 'month', usedPercent: 5 }] },
      } as never,
    });
    should(quotaOf(provider, NOW, open).state).equal('plenty');
  });
});
