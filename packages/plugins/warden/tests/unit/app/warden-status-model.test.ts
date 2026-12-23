import { InstantSchema } from '@ferretry/std';
import { describe, expect, it } from 'bun:test';
import type { WardenLogin } from '../../../app/wire.ts';
import {
  wardenExhaustionLabel,
  wardenInvestigationHead,
  wardenLoginProblem,
  wardenNeedsYouFerrets,
  wardenPacedUntil,
  wardenSelfWatchLine,
  wardenTriageLabel,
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
        wardenAction({ ferret: 'held', action: 'stop', outcome: 'held' }),
        wardenAction({ ferret: 'done', outcome: 'done' }),
      ],
    });

    // Act
    const ferrets = wardenNeedsYouFerrets(status);

    // Assert
    expect(ferrets).toEqual(['held', 'flagged']);
  });
});

describe('wardenTriageLabel', () => {
  const on = { configured: true, active: true, reason: 'configured' } as const;
  const off = { configured: false, active: false, reason: 'configured' } as const;

  it('should say a layer stopped only for this hour is paced, and until when', () => {
    // Arrange
    const base = wardenStatus();
    const paced = wardenStatus({
      triage: {
        jev: { configured: true, active: false, reason: 'jev_cap' },
        llm: { configured: true, active: false, reason: 'investigation_cap' },
      },
      spend: {
        ...base.spend,
        capsHit: ['jev', 'investigation'],
        capsPaced: ['jev'],
        pacedUntil: InstantSchema.parse('2026-10-29T07:00:00.000Z'),
      },
    });

    // Act / Assert
    expect(wardenTriageLabel(paced)).toBe('Rules only (Jev paused until 07:00, LLM cap hit)');
    expect(wardenPacedUntil(paced, 'jev')).toBe('07:00 UTC');
    expect(wardenPacedUntil(paced, 'investigation')).toBeUndefined();
  });

  it('should name the layers in effect, any the owner switched on that a cap stopped, or Off', () => {
    // Arrange
    const both = wardenStatus({ config: wardenConfig({ layers: { jev: true, llm: true } }) });
    const capped = wardenStatus({
      triage: { jev: { configured: true, active: false, reason: 'jev_cap' }, llm: on },
    });
    const investigationCapped = wardenStatus({
      triage: { jev: on, llm: { configured: true, active: false, reason: 'investigation_cap' } },
    });
    const rules = wardenStatus();
    const off_ = wardenStatus({ config: wardenConfig({ enabled: false }) });
    const disabled = wardenStatus({
      triage: {
        jev: { configured: true, active: false, reason: 'disabled' },
        llm: { configured: true, active: false, reason: 'disabled' },
      },
    });

    // Act
    const labels = [both, capped, investigationCapped, rules, off_, disabled].map(wardenTriageLabel);

    // Assert
    expect(labels).toEqual([
      'Rules + Jev + LLM',
      'Rules + LLM (Jev cap hit)',
      'Rules + Jev (LLM cap hit)',
      'Rules only',
      'Off',
      'Off',
    ]);
    expect(wardenTriageLabel(wardenStatus({ triage: { jev: off, llm: on } }))).toBe('Rules + LLM');
  });

  it('should say only "paused" where the view has no amounts, as a ferret’s has: it cannot tell a day’s cap from an hour’s', () => {
    // Arrange: a ferret's status carries no `spend`, so a layer a cap stopped reads `*_cap` for either cause.
    const ferretView = (overrides: Parameters<typeof wardenStatus>[0]) => {
      const { spend: _amounts, ...view } = wardenStatus(overrides);
      return view as ReturnType<typeof wardenStatus>;
    };
    const llmStopped = ferretView({
      triage: { jev: on, llm: { configured: true, active: false, reason: 'investigation_cap' } },
    });
    const jevStopped = ferretView({
      triage: { jev: { configured: true, active: false, reason: 'jev_cap' }, llm: on },
    });

    // Assert
    expect(wardenTriageLabel(llmStopped)).toBe('Rules + Jev (full checks paused)');
    expect(wardenTriageLabel(jevStopped)).toBe('Rules + LLM (Jev paused)');
    for (const view of [llmStopped, jevStopped]) expect(wardenTriageLabel(view)).not.toMatch(/cap/i);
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

  it('should label investigations off for want of a login', () => {
    // Arrange
    const status = wardenStatus({
      triage: {
        jev: { configured: false, active: false, reason: 'configured' },
        llm: { configured: true, active: false, reason: 'no_login' },
      },
    });

    // Act / Assert
    expect(wardenTriageLabel(status)).toBe('Rules only (no login)');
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
