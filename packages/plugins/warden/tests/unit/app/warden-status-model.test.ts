import { InstantSchema } from '@ferretry/std';
import { describe, expect, it } from 'bun:test';
import type { WardenLogin } from '../../../app/wire.ts';
import {
  wardenAccountLabel,
  wardenAccountTitle,
  wardenFlagDigest,
  wardenExhaustionLabel,
  wardenInvestigationHead,
  wardenLoginProblem,
  wardenNeedsLabel,
  wardenNeedsYouCount,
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

describe('wardenAccountLabel and wardenAccountTitle', () => {
  it('names the login as its owner wrote it, never trimming a prefix off', () => {
    expect(wardenAccountLabel({ agent: 'claude-default' })).toBe('claude-default');
    expect(wardenAccountLabel({ agent: 'claude-auto-review' })).toBe('claude-auto-review');
    expect(wardenAccountLabel({ agent: 'codex-default' })).toBe('codex-default');
    expect(wardenAccountLabel({ agent: 'gemini-sol' })).toBe('gemini-sol');
  });

  it('uses the daemon’s own stated reason and never invents one', () => {
    expect(wardenAccountTitle({ eligible: true })).toBe('healthy');
    expect(wardenAccountTitle({ eligible: false, reason: 'demoted' })).toBe('demoted');
    expect(wardenAccountTitle({ eligible: false })).toBe('ineligible');
  });
});

describe('wardenFlagDigest', () => {
  it('reads clean with nothing to say when there are no flags', () => {
    expect(wardenFlagDigest([])).toEqual({ count: 0, clean: true, summary: '', detail: '' });
  });

  it('should name each flag by a plain chip and callsign, falling back to the ferret id', () => {
    // Arrange
    const flags = [
      wardenFlag({ name: 'ms-98', ferret: 'sess-1' }),
      wardenFlag({ kind: 'sus_thinking', ferret: 'sess-2' }),
    ];

    // Act
    const digest = wardenFlagDigest(flags);

    // Assert
    expect(digest.detail).toBe('pane lost: Ms-98\nlong think: sess-2');
  });

  it('should cap the glance at three distinct chips and count the rest', () => {
    // Arrange
    const flags = [
      wardenFlag({ kind: 'dead_monitor' }),
      wardenFlag({ kind: 'sus_thinking' }),
      wardenFlag({ kind: 'sus_subprocess' }),
      wardenFlag({ kind: 'quota_reset_passed' }),
      wardenFlag({ kind: 'bootstrap_degraded' }),
    ];

    // Act
    const digest = wardenFlagDigest(flags);

    // Assert
    expect(digest.summary).toBe('pane lost, long think, long command +2');
    expect(digest.count).toBe(5);
    expect(digest.clean).toBe(false);
  });

  it('should say a repeated kind once and add no overflow marker', () => {
    // Arrange
    const flags = [wardenFlag(), wardenFlag(), wardenFlag()];

    // Act
    const digest = wardenFlagDigest(flags);

    // Assert
    expect(digest.summary).toBe('pane lost');
    expect(digest.count).toBe(3);
  });
});

describe('wardenNeedsYouCount', () => {
  it('should count held actions and flags nothing investigates or cleared, once per ferret', () => {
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
    const count = wardenNeedsYouCount(status);

    // Assert
    expect(count).toBe(2);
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
    expect(wardenTriageLabel(paced, { timeZone: 'America/Los_Angeles' })).toBe(
      'Rules only (Jev paused until Thu 12:00 AM PDT, LLM cap hit)',
    );
    expect(wardenPacedUntil(paced, 'jev', { timeZone: 'America/Los_Angeles' })).toBe('Thu 12:00 AM PDT');
    // The DEVICE's zone, whatever the daemon's: Singapore reads GMT+8, UTC reads UTC, never a fixed "UTC" cut out of the ISO text.
    expect(wardenPacedUntil(paced, 'jev', { timeZone: 'Asia/Singapore' })).toBe('Thu 3:00 PM GMT+8');
    expect(wardenPacedUntil(paced, 'jev', { timeZone: 'UTC' })).toBe('Thu 7:00 AM UTC');
    expect(wardenTriageLabel(paced, { timeZone: 'Asia/Singapore' })).toBe(
      'Rules only (Jev paused until Thu 3:00 PM GMT+8, LLM cap hit)',
    );
    expect(wardenPacedUntil(paced, 'investigation')).toBeUndefined();
  });

  it('should word the strip’s number true in every mix: items above zero, "no Warden flags" or "no flags waiting" at zero', () => {
    // Arrange
    const noFlags = wardenStatus({ flags: [] });
    const flagged = wardenStatus({ flags: [wardenFlag({ ferret: 'ms-98', kind: 'sus_thinking' })] });
    const notice = {
      id: 'A9',
      title: 'The disk is nearly full',
      why: 'Disk: 97% full.',
      howToResolve: 'Free disk space.',
      since: InstantSchema.parse('2026-07-31T11:00:00.000Z'),
      needsOwner: true,
    };
    const withNotice = wardenStatus({ notices: [notice] });
    const ferret = wardenStatus({ wardenRunning: false });

    // Act / Assert: above zero, whatever it counts (flagged ferrets, held actions, notices), it says items
    expect(wardenNeedsLabel(flagged, 1, true)).toBe('1 Warden item');
    expect(wardenNeedsLabel(flagged, 2, true)).toBe('2 Warden items');
    expect(wardenNeedsLabel(withNotice, 1, true)).toBe('1 Warden item');
    expect(wardenNeedsLabel(noFlags, 3, true)).toBe('3 Warden items');
    // Zero: none at all, or some that are being looked at
    expect(wardenNeedsLabel(noFlags, 0, true)).toBe('no Warden flags');
    expect(wardenNeedsLabel(flagged, 0, true)).toBe('no flags waiting');
    expect(wardenNeedsLabel(noFlags, 0, false)).toBe('no evidence yet');
    // The ferret's own view keeps its words.
    expect(wardenNeedsLabel(ferret, 0, true)).toBe('no flags for your work');
    expect(wardenNeedsLabel(ferret, 3, true)).toBe('3 flagged for your work');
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
    const labels = [both, capped, investigationCapped, rules, off_, disabled].map(status => wardenTriageLabel(status));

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
