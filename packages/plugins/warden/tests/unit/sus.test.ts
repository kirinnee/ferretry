import { describe, it } from 'bun:test';
import should from 'should';
import {
  ledgerAges,
  livenessLedgerOf,
  loadFactor,
  MAX_LOAD_FACTOR,
  susFindings,
  type WardenLivenessLedger,
  type WardenSessionState,
  waitingOnOwner,
} from '../../daemon/lib/index.ts';

const NOW = Date.parse('2026-07-30T12:00:00.000Z');
const ago = (seconds: number): string => new Date(NOW - seconds * 1_000).toISOString();

const options = { susThinkingSeconds: 600, susSubprocessSeconds: 900, tickSeconds: 30 };

describe('liveness ledger ages', () => {
  it('should report seconds since each observed signal', () => {
    // Arrange
    const ledger: WardenLivenessLedger = {
      lastTranscriptAt: ago(120),
      lastCounterAdvanceAt: ago(10),
      lastTokenAdvanceAt: ago(45),
      lastSubprocessAt: ago(5),
      lastPaneChangeAt: ago(1),
    };

    // Act
    const ages = ledgerAges(ledger, NOW);

    // Assert
    should(ages).eql({
      transcript: 120,
      counterAdvance: 10,
      tokenAdvance: 45,
      subprocess: 5,
      paneChange: 1,
      meaningfulPane: Number.POSITIVE_INFINITY,
    });
  });

  it('should report Infinity for signals never seen and with no anchor', () => {
    // Arrange / Act
    const ages = ledgerAges({}, NOW);

    // Assert
    should(ages.transcript).eql(Number.POSITIVE_INFINITY);
    should(ages.paneChange).eql(Number.POSITIVE_INFINITY);
  });

  it('should floor unseen signals at the turn anchor so a fresh turn never reads as frozen', () => {
    // Arrange
    const anchorMs = NOW - 30_000;

    // Act
    const ages = ledgerAges({ lastTranscriptAt: ago(9_000) }, NOW, anchorMs);

    // Assert
    should(ages.transcript).eql(30);
    should(ages.subprocess).eql(30);
  });

  it('should never report a negative age for a signal in the future', () => {
    // Arrange / Act
    const ages = ledgerAges({ lastPaneChangeAt: new Date(NOW + 60_000).toISOString() }, NOW);

    // Assert
    should(ages.paneChange).eql(0);
  });

  it('should project a session state into a ledger', () => {
    // Arrange
    const state: WardenSessionState = {
      status: 'thinking',
      lastTranscriptAt: ago(5),
      lastCounterAdvanceAt: ago(4),
      lastTokenAdvanceAt: ago(3),
      lastSubprocessAt: ago(2),
      subprocessSince: ago(60),
      lastPaneAt: ago(1),
    };

    // Act
    const ledger = livenessLedgerOf(state);

    // Assert
    should(ledger.lastPaneChangeAt).eql(state.lastPaneAt);
    should(ledger.subprocessSince).eql(state.subprocessSince);
  });
});

describe('sus classifiers', () => {
  it('should flag a silent think when the work indicator is active and the transcript is stale', () => {
    // Arrange
    const ledger: WardenLivenessLedger = { lastCounterAdvanceAt: ago(5), lastTranscriptAt: ago(1_200) };

    // Act
    const findings = susFindings(ledger, NOW, options);

    // Assert
    should(findings).have.length(1);
    should(findings[0]?.kind).eql('sus_thinking');
    should(findings[0]?.forSeconds).eql(1_200);
    should(findings[0]?.detail).containEql('20m');
  });

  it('should exempt a think whose token counter is still climbing', () => {
    // Arrange
    const ledger: WardenLivenessLedger = {
      lastCounterAdvanceAt: ago(5),
      lastTokenAdvanceAt: ago(5),
      lastTranscriptAt: ago(5_000),
    };

    // Act
    const findings = susFindings(ledger, NOW, options);

    // Assert
    should(findings).be.empty();
  });

  it('should not flag a think whose indicator went quiet more than two ticks ago', () => {
    // Arrange
    const ledger: WardenLivenessLedger = { lastCounterAdvanceAt: ago(61), lastTranscriptAt: ago(5_000) };

    // Act
    const findings = susFindings(ledger, NOW, options);

    // Assert
    should(findings).be.empty();
  });

  it('should describe a never-grown transcript as the whole turn rather than a negative age', () => {
    // Arrange
    const ledger: WardenLivenessLedger = { lastCounterAdvanceAt: ago(5) };

    // Act
    const findings = susFindings(ledger, NOW, options);

    // Assert
    should(findings).have.length(1);
    should(findings[0]?.forSeconds).be.undefined();
    should(findings[0]?.detail).containEql('the whole turn');
  });

  it('should flag a long continuous subprocess episode that is still alive', () => {
    // Arrange
    const ledger: WardenLivenessLedger = { lastSubprocessAt: ago(10), subprocessSince: ago(1_800) };

    // Act
    const findings = susFindings(ledger, NOW, options);

    // Assert
    should(findings).have.length(1);
    should(findings[0]?.kind).eql('sus_subprocess');
    should(findings[0]?.forSeconds).eql(1_800);
  });

  it('should not flag a subprocess episode shorter than the threshold', () => {
    // Arrange
    const ledger: WardenLivenessLedger = { lastSubprocessAt: ago(10), subprocessSince: ago(60) };

    // Act
    const findings = susFindings(ledger, NOW, options);

    // Assert
    should(findings).be.empty();
  });

  it('should not flag a stale subprocess sighting even when the episode start is ancient', () => {
    // Arrange
    const ledger: WardenLivenessLedger = { lastSubprocessAt: ago(600), subprocessSince: ago(9_000) };

    // Act
    const findings = susFindings(ledger, NOW, options);

    // Assert
    should(findings).be.empty();
  });

  it('should ignore a live subprocess with no recorded episode start', () => {
    // Arrange
    const ledger: WardenLivenessLedger = { lastSubprocessAt: ago(5) };

    // Act
    const findings = susFindings(ledger, NOW, options);

    // Assert
    should(findings).be.empty();
  });

  it('should default the tick to thirty seconds when the caller omits it', () => {
    // Arrange
    const ledger: WardenLivenessLedger = { lastCounterAdvanceAt: ago(59), lastTranscriptAt: ago(5_000) };

    // Act
    const findings = susFindings(ledger, NOW, {
      susThinkingSeconds: options.susThinkingSeconds,
      susSubprocessSeconds: options.susSubprocessSeconds,
    });

    // Assert
    should(findings.map(finding => finding.kind)).eql(['sus_thinking']);
  });

  it('should call it a command, not a thought, when a long one runs under a silent work indicator', () => {
    // Arrange
    const ledger: WardenLivenessLedger = {
      lastCounterAdvanceAt: ago(5),
      lastTranscriptAt: ago(1_200),
      lastSubprocessAt: ago(5),
      subprocessSince: ago(1_200),
    };

    // Act
    const findings = susFindings(ledger, NOW, options);

    // Assert
    should(findings.map(finding => finding.kind)).eql(['sus_subprocess']);
  });

  describe('while a real command is seen running and the harness shows its clock', () => {
    const usual = {
      susThinkingSeconds: 900,
      susSubprocessSeconds: 600,
      tickSeconds: 30,
      turnState: 'working' as const,
    };
    /** The work indicator climbs, tokens stand; the command began, and the rest went quiet, so many minutes ago. */
    const runs = (began: number, quiet: number, more: WardenLivenessLedger = {}): WardenLivenessLedger => ({
      lastCounterAdvanceAt: ago(5),
      lastActiveWorkAt: ago(5),
      lastSubprocessAt: ago(5),
      lastRealChildAt: ago(5),
      subprocessKey: 'pid:40',
      subprocessSince: ago(began * 60),
      lastTranscriptAt: ago(quiet * 60),
      lastMeaningfulPaneAt: ago(quiet * 60),
      ...more,
    });
    const kinds = (ledger: WardenLivenessLedger) => susFindings(ledger, NOW, usual).map(finding => finding.kind);

    it('should say nothing of one that is quiet for sixteen minutes, and call it a stuck command after twenty', () => {
      // Act / Assert
      should(kinds(runs(16, 16))).eql([]);
      should(kinds(runs(21, 21))).eql(['sus_subprocess']);
    });

    it('should say nothing of one that prints, however long the transcript stands still', () => {
      // Act / Assert
      should(kinds(runs(60, 60, { lastMeaningfulPaneAt: ago(20) }))).eql([]);
    });

    it('should still find a thought that hangs beside a command left in the background', () => {
      // Act / Assert: one that has run for two hours, and one that starts anew every minute
      should(kinds(runs(120, 21))).eql(['sus_subprocess']);
      should(kinds(runs(1, 19))).eql([]);
      should(kinds(runs(1, 21))).eql(['sus_thinking']);
    });

    it('should say nothing while the judge of commands waits for its look, and a thought only where the command starts anew for ever', () => {
      const held = { commandHeld: true as const };
      // Act / Assert
      should(kinds(runs(29, 29, held))).eql([]);
      should(kinds(runs(29, 29))).eql(['sus_subprocess']);
      should(kinds(runs(1, 79, held))).eql([]);
      should(kinds(runs(1, 81, held))).eql(['sus_thinking']);
    });

    it('should not call it a thought in the half minute before the command itself is old enough', () => {
      // Act / Assert
      should(kinds(runs(19.5, 20.2))).eql([]);
    });

    it('should call the thought as early as ever when only the harness’s own footer tells of a shell at rest', () => {
      // Arrange
      const { lastRealChildAt: _none, subprocessKey: _noKey, ...footer } = runs(120, 16);

      // Act / Assert
      should(kinds({ ...footer, lastFooterOnlyAt: ago(5) })).eql(['sus_thinking']);
    });
  });
});

describe('waiting on the owner — no investigation', () => {
  const silentThink: WardenLivenessLedger = { lastCounterAdvanceAt: ago(5), lastTranscriptAt: ago(5_000) };
  const longCommand: WardenLivenessLedger = { lastSubprocessAt: ago(5), subprocessSince: ago(5_000) };

  it.each([
    ['needs-input', silentThink],
    ['needs-input', longCommand],
    ['your-turn', silentThink],
  ] as const)('should raise nothing while the turn state is %s', (turnState, ledger) => {
    // Act
    const findings = susFindings(ledger, NOW, { ...options, turnState });

    // Assert
    should(findings).be.empty();
  });

  it('should know the owner is the one who must move once the turn is over and nothing of its own runs', () => {
    // Act / Assert
    should(waitingOnOwner('your-turn', false)).be.true();
    should(waitingOnOwner('needs-input', true)).be.true();
    should(waitingOnOwner('your-turn', true)).be.false();
    should(waitingOnOwner('working', false)).be.false();
    should(waitingOnOwner(undefined, false)).be.false();
  });

  it('should resume by itself the moment the ferret works again', () => {
    // Act
    const findings = susFindings(silentThink, NOW, { ...options, turnState: 'working' });

    // Assert
    should(findings.map(finding => finding.kind)).eql(['sus_thinking']);
  });
});

describe('stuck mid-turn', () => {
  const stuck = { ...options, susSubprocessSeconds: 600, turnState: 'working' as const };

  it('should flag a command that ran ten minutes with nothing moving', () => {
    // Arrange
    const ledger: WardenLivenessLedger = {
      lastSubprocessAt: ago(5),
      subprocessSince: ago(660),
      lastTranscriptAt: ago(700),
      lastMeaningfulPaneAt: ago(650),
    };

    // Act
    const findings = susFindings(ledger, NOW, stuck);

    // Assert
    should(findings.map(finding => finding.kind)).eql(['sus_subprocess']);
    should(findings[0]?.detail).containEql('nothing moving for 10m');
  });

  it.each([
    ['the transcript grew', { lastTranscriptAt: ago(30) }],
    ['the token counter climbed', { lastTokenAdvanceAt: ago(30) }],
    ['the screen moved beyond the spinner', { lastMeaningfulPaneAt: ago(30) }],
  ] as const)('should not flag a long command while %s', (_name, moved) => {
    // Arrange
    const ledger: WardenLivenessLedger = {
      lastSubprocessAt: ago(5),
      subprocessSince: ago(5_000),
      lastTranscriptAt: ago(5_000),
      lastMeaningfulPaneAt: ago(5_000),
      ...moved,
    };

    // Act
    const findings = susFindings(ledger, NOW, stuck);

    // Assert
    should(findings).be.empty();
  });

  it('should ignore a pane that only repaints its spinner', () => {
    // Arrange — the raw pane changed seconds ago; nothing meaningful has for an hour.
    const ledger: WardenLivenessLedger = {
      lastSubprocessAt: ago(5),
      subprocessSince: ago(3_600),
      lastPaneChangeAt: ago(5),
      lastMeaningfulPaneAt: ago(3_600),
      lastCounterAdvanceAt: ago(5),
    };

    // Act
    const findings = susFindings(ledger, NOW, stuck);

    // Assert
    should(findings.map(finding => finding.kind)).containEql('sus_subprocess');
  });

  it('should still flag a command left running after the turn ended — a poll loop that can never finish', () => {
    // Arrange
    const ledger: WardenLivenessLedger = {
      lastSubprocessAt: ago(5),
      subprocessSince: ago(3_600),
      lastTranscriptAt: ago(3_600),
      lastMeaningfulPaneAt: ago(3_600),
    };

    // Act
    const findings = susFindings(ledger, NOW, { ...stuck, turnState: 'your-turn' });

    // Assert
    should(findings.map(finding => finding.kind)).eql(['sus_subprocess']);
    should(findings[0]?.detail).containEql('after its turn ended');
  });

  it('should not measure quiet from before the command began', () => {
    // Arrange — a ten-minute command after an hour of nothing: quiet is ten minutes, not seventy.
    const ledger: WardenLivenessLedger = {
      lastSubprocessAt: ago(5),
      subprocessSince: ago(300),
      lastTranscriptAt: ago(4_200),
    };

    // Act
    const findings = susFindings(ledger, NOW, stuck);

    // Assert
    should(findings).be.empty();
  });
});

describe('a ferret that is plainly working is not stuck in a command', () => {
  const stuck = { ...options, susSubprocessSeconds: 600, turnState: 'working' as const };
  /** A command that ran 20 minutes with nothing moving: flagged, unless something says otherwise. */
  const wedged: WardenLivenessLedger = {
    lastSubprocessAt: ago(5),
    subprocessSince: ago(1_200),
    lastTranscriptAt: ago(1_300),
    lastMeaningfulPaneAt: ago(1_250),
  };

  it('should not flag it while its pane shows the working indicator now ("esc to interrupt")', () => {
    // Act / Assert
    const fifteenMinutes: WardenLivenessLedger = { ...wedged, subprocessSince: ago(900), lastTranscriptAt: ago(1_000) };
    should(susFindings({ ...fifteenMinutes, lastActiveWorkAt: ago(20) }, NOW, stuck)).be.empty();
  });

  it('should flag a command under an unchanged working screen once the extended quiet limit passes — never for ever', () => {
    // Arrange: the same screen over the same live child, its indicator repainted on every tick
    const frozenSpinner = (quietSeconds: number): WardenLivenessLedger => ({
      lastSubprocessAt: ago(5),
      lastActiveWorkAt: ago(5),
      subprocessSince: ago(quietSeconds),
      lastTranscriptAt: ago(quietSeconds + 100),
      lastMeaningfulPaneAt: ago(quietSeconds + 50),
    });

    // Act / Assert: waited out past the usual ten minutes, flagged at twice that
    should(susFindings(frozenSpinner(1_000), NOW, stuck)).be.empty();
    should(susFindings(frozenSpinner(1_250), NOW, stuck).map(finding => finding.kind)).eql(['sus_subprocess']);
    // The wait is capped at an hour, however long the usual threshold is
    should(susFindings(frozenSpinner(3_700), NOW, { ...stuck, susSubprocessSeconds: 3_000 }).map(f => f.kind)).eql([
      'sus_subprocess',
    ]);
    should(susFindings(frozenSpinner(3_500), NOW, { ...stuck, susSubprocessSeconds: 3_000 })).be.empty();
    // A limit longer than the cap is never shortened
    should(susFindings(frozenSpinner(4_000), NOW, { ...stuck, susSubprocessSeconds: 5_000 })).be.empty();
  });

  it('should not flag a footer-only child (no concrete command) in any turn state, however long it runs', () => {
    // Arrange
    const idle: WardenLivenessLedger = {
      lastSubprocessAt: ago(5),
      lastFooterOnlyAt: ago(5),
      subprocessSince: ago(7_200),
      lastTranscriptAt: ago(7_300),
      lastMeaningfulPaneAt: ago(7_300),
    };

    // Act / Assert
    should(susFindings(idle, NOW, { ...stuck, turnState: 'your-turn' })).be.empty();
    // Mid-turn too: a command Terminals can see always carries its process id, so a footer alone proves none is awaited
    should(susFindings(idle, NOW, { ...stuck, turnState: 'working' })).be.empty();
    should(susFindings(idle, NOW, { ...stuck, turnState: undefined })).be.empty();
    // A footer last seen long ago says nothing about now
    should(
      susFindings({ ...idle, lastFooterOnlyAt: ago(500) }, NOW, { ...stuck, turnState: 'your-turn' }).map(
        finding => finding.kind,
      ),
    ).eql(['sus_subprocess']);
  });

  it('should keep the normal rule, with the capped limit, for a real command beside a footer', () => {
    // Arrange: the command was seen on its own on the last look, the footer a look before
    const real = (quietSeconds: number): WardenLivenessLedger => ({
      lastSubprocessAt: ago(5),
      lastRealChildAt: ago(5),
      lastFooterOnlyAt: ago(40),
      subprocessKey: 'pid:40',
      subprocessSince: ago(quietSeconds),
      lastTranscriptAt: ago(quietSeconds + 100),
      lastMeaningfulPaneAt: ago(quietSeconds + 100),
    });
    const left = { ...stuck, turnState: 'your-turn' as const };

    // Act / Assert
    should(susFindings(real(1_000), NOW, left)).be.empty();
    should(susFindings(real(1_300), NOW, left).map(finding => finding.kind)).eql(['sus_subprocess']);
    should(susFindings(real(7_200), NOW, left).map(finding => finding.kind)).eql(['sus_subprocess']);
  });

  it('should read a footer that was seen later than the last real command as at rest again', () => {
    // Act / Assert
    should(
      susFindings(
        {
          lastSubprocessAt: ago(5),
          lastRealChildAt: ago(50),
          lastFooterOnlyAt: ago(5),
          subprocessSince: ago(7_200),
          lastTranscriptAt: ago(7_300),
          lastMeaningfulPaneAt: ago(7_300),
        },
        NOW,
        { ...stuck, turnState: 'your-turn' },
      ),
    ).be.empty();
  });

  it('should wait longer on a command left running after the turn ended than on one the turn awaits', () => {
    // Arrange: ten and a half minutes of quiet
    const left: WardenLivenessLedger = {
      lastSubprocessAt: ago(5),
      subprocessSince: ago(660),
      lastTranscriptAt: ago(700),
      lastMeaningfulPaneAt: ago(650),
    };

    // Act / Assert
    should(susFindings(left, NOW, { ...stuck, turnState: 'working' }).map(finding => finding.kind)).eql([
      'sus_subprocess',
    ]);
    should(susFindings(left, NOW, { ...stuck, turnState: 'your-turn' })).be.empty();
  });

  it('should flag it once the indicator has been gone for more than two ticks, or was never seen', () => {
    // Act / Assert
    should(susFindings({ ...wedged, lastActiveWorkAt: ago(90) }, NOW, stuck).map(finding => finding.kind)).eql([
      'sus_subprocess',
    ]);
    should(susFindings(wedged, NOW, stuck).map(finding => finding.kind)).eql(['sus_subprocess']);
    should(susFindings({ ...wedged, lastActiveWorkAt: 'garbled' }, NOW, stuck).map(finding => finding.kind)).eql([
      'sus_subprocess',
    ]);
  });

  it('should stretch both thresholds by the load factor: 20 minutes is not stuck at three times the usual', () => {
    // Act / Assert
    should(susFindings(wedged, NOW, { ...stuck, loadFactor: 2 }).map(finding => finding.kind)).eql(['sus_subprocess']);
    should(susFindings(wedged, NOW, { ...stuck, loadFactor: 3 })).be.empty();
    should(
      susFindings({ lastCounterAdvanceAt: ago(5), lastTranscriptAt: ago(900) }, NOW, {
        ...options,
        susThinkingSeconds: 600,
        turnState: 'working',
        loadFactor: 2,
      }),
    ).be.empty();
    // A factor below one never shortens a threshold.
    should(susFindings(wedged, NOW, { ...stuck, loadFactor: 0.1 }).map(finding => finding.kind)).eql([
      'sus_subprocess',
    ]);
  });
});

describe('how loaded the host is', () => {
  it('should be the load per core, from one up to four', () => {
    // Act / Assert
    should(loadFactor({ load1: 90, cores: 32 })).be.approximately(2.8125, 0.0001);
    should(loadFactor({ load1: 8, cores: 32 })).equal(1);
    should(loadFactor({ load1: 500, cores: 32 })).equal(MAX_LOAD_FACTOR);
  });

  it('should read a host whose load cannot be read as not loaded', () => {
    // Act / Assert
    should(loadFactor(undefined)).equal(1);
    should(loadFactor({ load1: Number.NaN, cores: 32 })).equal(1);
    should(loadFactor({ load1: 90, cores: 0 })).equal(1);
  });
});
