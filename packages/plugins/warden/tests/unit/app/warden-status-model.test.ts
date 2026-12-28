import { describe, expect, it } from 'bun:test';
import type { WardenLogin } from '../../../app/wire.ts';
import {
  wardenCapBackAt,
  wardenExhaustionLabel,
  wardenInvestigationHead,
  wardenLoginProblem,
  wardenNeedsYouFerrets,
  wardenPacedUntil,
  wardenSelfWatchLine,
} from '../../../app/features/warden/warden-status-model.ts';
import {
  wardenAccount,
  wardenAction,
  wardenFlag,
  wardenConfig,
  wardenFailover,
  wardenInvestigation,
  wardenStatus,
} from '../../support/app/warden.ts';

describe('wardenExhaustionLabel', () => {
  it('says nothing at all while failover is healthy', () => {
    expect(wardenExhaustionLabel(undefined)).toBeUndefined();
    expect(wardenExhaustionLabel(wardenFailover())).toBeUndefined();
  });

  it('distinguishes an auth failure from a quota failure, because the fixes differ', () => {
    const exhaustedSince = '2026-07-31T00:00:00.000Z';
    const authFailed = wardenFailover({
      exhaustedSince,
      accounts: [wardenAccount({ eligible: false, quota: { authOk: false } })],
    });
    const quotaFailed = wardenFailover({
      exhaustedSince,
      accounts: [wardenAccount({ eligible: false, reason: 'weekly limit reached' })],
    });

    expect(wardenExhaustionLabel(authFailed)).toBe('no warden credentials!');
    expect(wardenExhaustionLabel(quotaFailed)).toBe('no usable warden account!');
  });

  it('reads a stated credentials reason as an auth failure', () => {
    const failover = wardenFailover({
      exhaustedSince: '2026-07-31T00:00:00.000Z',
      accounts: [wardenAccount({ eligible: false, reason: 'credentials rejected by the provider' })],
    });

    expect(wardenExhaustionLabel(failover)).toBe('no warden credentials!');
  });

  it('needs EVERY account to be an auth failure before blaming credentials', () => {
    const failover = wardenFailover({
      exhaustedSince: '2026-07-31T00:00:00.000Z',
      accounts: [
        wardenAccount({ agent: 'a', eligible: false, quota: { authOk: false } }),
        wardenAccount({ agent: 'b', eligible: false, reason: 'at limit' }),
      ],
    });

    expect(wardenExhaustionLabel(failover)).toBe('no usable warden account!');
  });

  it('does not claim a credentials failure when there are no accounts to judge', () => {
    const failover = wardenFailover({ exhaustedSince: '2026-07-31T00:00:00.000Z', accounts: [] });

    expect(wardenExhaustionLabel(failover)).toBe('no usable warden account!');
  });
});

describe('wardenNeedsYouFerrets', () => {
  it('should name the ferrets with a held action or a flag nothing investigates or cleared, once each', () => {
    // Arrange
    const status = wardenStatus({
      flags: [
        wardenFlag({ ferret: 'flagged' }),
        wardenFlag({ ferret: 'investigated' }),
        wardenFlag({ ferret: 'blessed' }),
        wardenFlag({ ferret: 'held' }),
      ],
      investigations: [
        wardenInvestigation({ target: 'investigated', state: 'queued' }),
        wardenInvestigation({ id: 'w2', target: 'flagged', state: 'done' }),
      ],
      blessings: [{ ferret: 'blessed', kinds: ['dead_monitor'], expiresAt: '2026-07-31T13:00:00.000Z', by: 'jev' }],
      actions: [
        wardenAction({ ferret: 'held', action: 'stop', outcome: 'held', anomalyKind: 'dead_monitor' }),
        wardenAction({ ferret: 'done', outcome: 'done' }),
      ],
    });

    // Act
    const ferrets = wardenNeedsYouFerrets(status);

    // Assert
    expect(ferrets).toEqual(['held', 'flagged']);
  });
});

describe('the investigation login', () => {
  it('should read the resolved head off the failover status, else the stored order', () => {
    // Arrange
    const resolved = wardenStatus({
      config: wardenConfig({ accounts: [] }),
      failover: wardenFailover({ accounts: [wardenAccount({ agent: 'claude-default' })] }),
    });
    const older = wardenStatus({ config: wardenConfig({ accounts: [{ agent: 'claude-spare' }] }) });

    // Act / Assert
    expect(wardenInvestigationHead(resolved)?.agent).toBe('claude-default');
    expect(wardenInvestigationHead(older)?.agent).toBe('claude-spare');
  });

  it('should say why no investigation can run, and nothing when one can', () => {
    // Arrange
    const known: WardenLogin = { source: 'configured', unknown: [], available: ['a'] };
    const lost: WardenLogin = { source: 'configured', unknown: ['legacy-wrapper'], available: ['a'] };

    // Act / Assert
    expect(wardenLoginProblem(undefined, [])).toBeNull();
    expect(wardenLoginProblem({ source: 'not_set', unknown: [], available: [] }, [])).toBe(
      'No investigation login is set',
    );
    expect(wardenLoginProblem(known, [{ agent: 'a' }])).toBeNull();
    expect(wardenLoginProblem(known, [])).toBeNull();
    expect(wardenLoginProblem(lost, [{ agent: 'legacy-wrapper' }, { agent: 'a' }])).toBeNull();
    expect(wardenLoginProblem(lost, [{ agent: 'legacy-wrapper' }])).toBe("Unknown login 'legacy-wrapper'");
  });
});

describe('wardenSelfWatchLine', () => {
  it('says nothing from an older daemon that sends no field, nor for a healthy sweep', () => {
    expect(wardenSelfWatchLine(wardenStatus())).toBeUndefined();
    expect(wardenSelfWatchLine(wardenStatus({ selfWatch: { state: 'ok' } }))).toBeUndefined();
  });

  it('gives the daemon’s sentence, and alarms for quiet, silent and failing', () => {
    for (const state of ['quiet', 'silent', 'failing'] as const)
      expect(wardenSelfWatchLine(wardenStatus({ selfWatch: { state, sentence: 'It is stuck.' } }))).toEqual({
        sentence: 'It is stuck.',
        alarming: true,
      });
  });

  it('tells, without alarm, of a daemon that is late', () => {
    expect(wardenSelfWatchLine(wardenStatus({ selfWatch: { state: 'overloaded' } }))).toEqual({
      sentence: 'Warden is late because the daemon is overloaded.',
      alarming: false,
    });
  });

  it('has a plain sentence of its own when a daemon names a problem without one', () => {
    expect(wardenSelfWatchLine(wardenStatus({ selfWatch: { state: 'silent' } }))?.sentence).toContain('not sweeping');
  });
});

describe('wardenPacedUntil', () => {
  it('should say when a cap reached only for this hour is back, and nothing for a day cap', () => {
    const paced = wardenStatus({
      spend: { ...wardenStatus().spend, capsPaced: ['jev'], pacedUntil: '2026-07-31T07:00:00.000Z' } as never,
    });
    expect(wardenPacedUntil(paced, 'jev', { timeZone: 'America/Los_Angeles' })).toBe('Fri 12:00 AM PDT');
    // The device's own zone, whatever the daemon's: never a fixed "UTC" cut out of the ISO text.
    expect(wardenPacedUntil(paced, 'jev', { timeZone: 'Asia/Singapore' })).toBe('Fri 3:00 PM GMT+8');
    expect(wardenPacedUntil(paced, 'jev', { timeZone: 'UTC' })).toBe('Fri 7:00 AM UTC');
    expect(wardenPacedUntil(paced, 'investigation')).toBeUndefined();
  });
});

describe('wardenCapBackAt', () => {
  it('should word the next 00:00 UTC after the spend’s day in the viewer’s zone, with the day', () => {
    // Arrange
    const today = { day: '2026-07-31' };
    const nextDay = { day: '2026-08-01' };

    // Act / Assert
    expect(wardenCapBackAt(today, { timeZone: 'America/Los_Angeles' })).toBe('Fri, Jul 31, 5:00 PM PDT');
    expect(wardenCapBackAt(nextDay, { timeZone: 'America/Los_Angeles' })).toBe('Sat, Aug 1, 5:00 PM PDT');
    expect(wardenCapBackAt(today, { timeZone: 'Asia/Singapore' })).toBe('Sat, Aug 1, 8:00 AM GMT+8');
    expect(wardenCapBackAt(today, { timeZone: 'UTC' })).toBe('Sat, Aug 1, 12:00 AM UTC');
  });

  it('should say tomorrow when the day cannot be read', () => {
    // Arrange / Act / Assert
    expect(wardenCapBackAt({ day: 'not a day' }, { timeZone: 'UTC' })).toBe('tomorrow');
  });
});
