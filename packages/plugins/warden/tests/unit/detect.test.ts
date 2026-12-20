import { describe, it } from 'bun:test';
import should from 'should';
import {
  anomalySubject,
  declaredWaitDeadlineMs,
  detectAnomalies,
  fingerprintAnomalies,
  isTerminalStatus,
  isWardenScannableStatus,
  WAITING_BACKSTOP_MS,
  WARDEN_LABEL,
  type WardenAnomaly,
  type WardenDetectOptions,
  type WardenSessionConfig,
  type WardenSessionState,
  type WardenSessionView,
  susAnchorMs,
} from '../../daemon/lib/index.ts';

const NOW = Date.parse('2026-07-30T12:00:00.000Z');
const ago = (minutes: number): string => new Date(NOW - minutes * 60_000).toISOString();

const options: WardenDetectOptions = {
  unattendedMs: 15 * 60_000,
  terminalWindowMs: 60 * 60_000,
  susThinkingSeconds: 600,
  susSubprocessSeconds: 900,
};

const view = (
  id: string,
  state: WardenSessionState,
  config: Partial<WardenSessionConfig> = {},
  extras: { hasLiveMonitor?: boolean; hasDoneMarker?: boolean } = {},
): WardenSessionView => ({
  config: { id, mode: 'auto', createdAt: ago(600), updatedAt: ago(600), ...config },
  state,
  hasLiveMonitor: extras.hasLiveMonitor ?? true,
  hasDoneMarker: extras.hasDoneMarker,
});

const kinds = (anomalies: readonly WardenAnomaly[]): readonly string[] => anomalies.map(anomaly => anomaly.kind);

describe('warden status predicates', () => {
  it.each([
    { status: 'running' as const, scannable: true, terminal: false },
    { status: 'waiting' as const, scannable: true, terminal: false },
    { status: 'completed' as const, scannable: false, terminal: true },
    { status: 'kill_failed' as const, scannable: false, terminal: true },
    { status: 'created' as const, scannable: false, terminal: false },
  ])('should classify $status consistently', ({ status, scannable, terminal }) => {
    // Arrange / Act / Assert
    should(isWardenScannableStatus(status)).eql(scannable);
    should(isTerminalStatus(status)).eql(terminal);
  });
});

describe('declared wait deadlines', () => {
  it('should use an explicit until when it parses', () => {
    // Arrange / Act
    const deadline = declaredWaitDeadlineMs({ since: ago(120), until: ago(30) });

    // Assert
    should(deadline).eql(Date.parse(ago(30)));
  });

  it('should fall back to the backstop measured from since for an open-ended wait', () => {
    // Arrange / Act
    const deadline = declaredWaitDeadlineMs({ since: ago(60) });

    // Assert
    should(deadline).eql(Date.parse(ago(60)) + WAITING_BACKSTOP_MS);
  });

  it('should yield no deadline when the wait carries no usable anchor', () => {
    // Arrange / Act
    const deadline = declaredWaitDeadlineMs({ since: 'garbage', until: 'garbage' });

    // Assert
    should(deadline).be.undefined();
  });
});

describe('fleet anomaly detection', () => {
  it('should flag an actively working session with no live monitor handle', () => {
    // Arrange
    const sessions = [view('s1', { status: 'thinking', startedAt: ago(1) }, {}, { hasLiveMonitor: false })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['dead_monitor']);
    should(result.anomalies[0]?.detail).containEql('no live monitor handle');
  });

  it('should carry the teammate and label onto every anomaly it raises', () => {
    // Arrange
    const sessions = [
      view(
        's1',
        { status: 'running', startedAt: ago(1) },
        { teammate: 'atlas', label: 'batch-7' },
        { hasLiveMonitor: false },
      ),
    ];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies[0]?.teammate).eql('atlas');
    should(result.anomalies[0]?.label).eql('batch-7');
  });

  it('should never flag a warden session', () => {
    // Arrange
    const sessions = [view('w1', { status: 'thinking' }, { label: WARDEN_LABEL }, { hasLiveMonitor: false })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies).be.empty();
    should(result.fingerprint).eql('');
  });

  it('should never flag a session stamped as warden lineage, even with no parent to walk', () => {
    // Arrange — the spawning warden has been pruned entirely; only the stamp
    // records that this session descends from one.
    const orphan = view(
      'c1',
      { status: 'thinking' },
      { parent: 'gone-warden', wardenLineage: true },
      { hasLiveMonitor: false },
    );

    // Act
    const result = detectAnomalies([orphan], NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should still supervise a session whose unrelated parent has been pruned', () => {
    // Arrange — an unresolvable parent leaves ancestry unknown, and unknown
    // must not shield the whole fleet from supervision.
    const orphan = view('c1', { status: 'thinking' }, { parent: 'gone-session' }, { hasLiveMonitor: false });

    // Act
    const result = detectAnomalies([orphan], NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['dead_monitor']);
  });

  it('should never flag a descendant of a warden that is only in the full fleet index', () => {
    // Arrange — the warden itself already finished, so the live sweep slice
    // holds only its child.
    const warden = view('w1', { status: 'completed' }, { label: WARDEN_LABEL });
    const child = view('c1', { status: 'thinking' }, { parent: 'w1' }, { hasLiveMonitor: false });

    // Act
    const result = detectAnomalies([child], NOW, options, [warden]);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should terminate lineage resolution on a parent cycle', () => {
    // Arrange
    const left = view('a', { status: 'thinking' }, { parent: 'b' }, { hasLiveMonitor: false });
    const right = view('b', { status: 'running' }, { parent: 'a' }, { hasLiveMonitor: false });

    // Act
    const result = detectAnomalies([left, right], NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['dead_monitor', 'dead_monitor']);
  });

  it('should never flag an interactive session however long it idles', () => {
    // Arrange
    const sessions = [
      view(
        'i1',
        { status: 'awaiting_question', lastActivityAt: ago(4_000) },
        { mode: 'interactive' },
        { hasLiveMonitor: false },
      ),
    ];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should flag a question nobody answered once it passes the unattended threshold', () => {
    // Arrange
    const sessions = [view('s1', { status: 'awaiting_question', lastActivityAt: ago(40) })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['unattended_question']);
    should(result.anomalies[0]?.idleMinutes).eql(40);
    should(result.anomalies[0]?.assignedWarden).be.true();
  });

  it('should leave a freshly asked question alone', () => {
    // Arrange
    const sessions = [view('s1', { status: 'awaiting_user', lastActivityAt: ago(2) })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should anchor an unattended question on creation when no activity was ever recorded', () => {
    // Arrange
    const sessions = [view('s1', { status: 'awaiting_question' }, { createdAt: ago(90) })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies[0]?.idleMinutes).eql(90);
    should(result.anomalies[0]?.since).eql(ago(90));
  });

  it('should still flag a question with no timestamps at all', () => {
    // Arrange
    const sessions = [view('s1', { status: 'awaiting_question' }, { createdAt: undefined, updatedAt: undefined })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['unattended_question']);
    should(result.anomalies[0]?.idleMinutes).be.undefined();
    should(result.anomalies[0]?.since).be.undefined();
    should(result.anomalies[0]?.detail).containEql('the whole session');
  });

  it('should fall back to the config write time when a session carries no activity timestamp', () => {
    // Arrange — nothing but a fresh config write is known about this session.
    const sessions = [view('s1', { status: 'awaiting_user' }, { createdAt: undefined, updatedAt: ago(2) })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should not let a config write reset the idle clock on a real unanswered question', () => {
    // Arrange — the teammate last did something 40m ago; the config was
    // rewritten a minute ago for an unrelated reason.
    const sessions = [view('s1', { status: 'awaiting_question', lastActivityAt: ago(40) }, { updatedAt: ago(1) })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['unattended_question']);
    should(result.anomalies[0]?.idleMinutes).eql(40);
  });

  it('should treat a declared wait as deliberate rather than unattended', () => {
    // Arrange
    const sessions = [
      view('s1', { status: 'waiting', lastActivityAt: ago(120), waiting: { since: ago(120), until: ago(-60) } }),
    ];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should flag a declared wait whose deadline passed without a wake', () => {
    // Arrange
    const until = ago(30);
    const sessions = [view('s1', { status: 'waiting', waiting: { since: ago(120), until } })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['declared_wait_overdue']);
    should(result.anomalies[0]?.since).eql(until);
    should(result.anomalies[0]?.detail).containEql(until);
  });

  it('should describe an open-ended overdue wait by its backstop', () => {
    // Arrange
    const sessions = [view('s1', { status: 'waiting', waiting: { since: ago(300) } })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['declared_wait_overdue']);
    should(result.anomalies[0]?.detail).containEql('open-ended backstop');
  });

  it('should not fabricate an overdue deadline for a wait with an unparseable since', () => {
    // Arrange
    const sessions = [view('s1', { status: 'waiting', waiting: { since: 'whenever' } })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should ignore a declared wait recorded on a session that already settled', () => {
    // Arrange
    const sessions = [view('s1', { status: 'stopped', waiting: { since: ago(4_000), peer: 'ghost' } })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should flag a peer wait whose peer reached a terminal state', () => {
    // Arrange
    const peer = view('p1', { status: 'failed', finishedAt: ago(5_000) });
    const waiter = view('s1', { status: 'waiting', waiting: { since: ago(5), peer: 'p1', peerName: 'nova' } });

    // Act
    const result = detectAnomalies([waiter], NOW, options, [waiter, peer]);

    // Assert
    should(kinds(result.anomalies)).eql(['peer_wait_unanswerable']);
    should(result.anomalies[0]?.detail).containEql('nova');
    should(result.anomalies[0]?.detail).containEql('can never reply');
    should(result.anomalies[0]?.assignedWarden).be.true();
  });

  it('should flag a peer wait whose peer is not a known session', () => {
    // Arrange
    const sessions = [view('s1', { status: 'waiting', waiting: { since: ago(5), peer: 'ghost' } })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['peer_wait_unanswerable']);
    should(result.anomalies[0]?.detail).containEql('not a known session');
  });

  it('should leave a peer wait alone while the peer can still reply', () => {
    // Arrange
    const peer = view('p1', { status: 'running', startedAt: ago(1) });
    const waiter = view('s1', { status: 'waiting', waiting: { since: ago(5), peer: 'p1' } });

    // Act
    const result = detectAnomalies([waiter, peer], NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should ignore a wait that names itself as the peer', () => {
    // Arrange
    const sessions = [view('s1', { status: 'waiting', waiting: { since: ago(5), peer: 's1' } })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should flag recent wreckage that was never resumed or stopped', () => {
    // Arrange
    const sessions = [view('s1', { status: 'failed', finishedAt: ago(10), reason: 'harness exited 1' })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['abandoned_wreckage']);
    should(result.anomalies[0]?.detail).containEql('harness exited 1');
  });

  it('should omit the reason clause when the failure recorded none', () => {
    // Arrange
    const sessions = [view('s1', { status: 'stalled', finishedAt: ago(10) })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies[0]?.detail).eql('stalled within the sweep window and never resumed or stopped');
  });

  it('should ignore wreckage whose finish time is in the future', () => {
    // Arrange — clock skew, or a timestamp the agent wrote itself. A negative
    // age satisfies the upper bound trivially and would be re-flagged forever.
    const sessions = [view('s1', { status: 'failed', finishedAt: ago(-525_600) })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should ignore wreckage older than the sweep window', () => {
    // Arrange
    const sessions = [view('s1', { status: 'failed', finishedAt: ago(600) })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should not let a later config write drag ancient wreckage back into the sweep window', () => {
    // Arrange — the failure is hours old but the config was rewritten a minute ago.
    const sessions = [view('s1', { status: 'failed', finishedAt: ago(600) }, { updatedAt: ago(1) })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should fall back to the last activity when a failure recorded no finish time', () => {
    // Arrange
    const sessions = [view('s1', { status: 'failed', lastActivityAt: ago(5) })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['abandoned_wreckage']);
  });

  it('should ignore a failure with no usable timestamps at all', () => {
    // Arrange
    const sessions = [view('s1', { status: 'failed' }, { updatedAt: undefined })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should never call a session with a done marker abandoned wreckage', () => {
    // Arrange
    const sessions = [view('s1', { status: 'failed', finishedAt: ago(10) }, {}, { hasDoneMarker: true })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should flag a silent think and attach the liveness ledger for the assigned warden', () => {
    // Arrange
    const sessions = [
      view('s1', {
        status: 'thinking',
        startedAt: ago(120),
        lastCounterAdvanceAt: ago(0.1),
        lastTranscriptAt: ago(30),
      }),
    ];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['sus_thinking']);
    should(result.anomalies[0]?.idleMinutes).eql(30);
    should(result.anomalies[0]?.ledger?.lastTranscriptAt).eql(ago(30));
  });

  it('should not flag a command a working ferret waits on, and stretch the thresholds on a loaded host', () => {
    // Arrange: a command that ran 30 minutes with nothing moving, and a ferret whose pane shows it working or not
    const wedged = {
      status: 'running' as const,
      turnState: 'working' as const,
      startedAt: ago(120),
      lastSubprocessAt: ago(0.1),
      subprocessSince: ago(30),
      lastTranscriptAt: ago(40),
    };
    const fifteenMinutes = { ...wedged, subprocessSince: ago(15), lastTranscriptAt: ago(25) };

    // Act
    const stuck = detectAnomalies([view('s1', wedged)], NOW, options);
    const working = detectAnomalies([view('s1', { ...fifteenMinutes, lastActiveWorkAt: ago(0.1) })], NOW, options);
    const loaded = detectAnomalies([view('s1', wedged)], NOW, { ...options, loadFactor: 3 });

    // Assert
    should(kinds(stuck.anomalies)).eql(['sus_subprocess']);
    should(working.anomalies).be.empty();
    should(loaded.anomalies).be.empty();
  });

  it('should anchor a sus anomaly on when the weirdness started', () => {
    // Arrange
    const sessions = [
      view('s1', {
        status: 'thinking',
        startedAt: ago(120),
        lastCounterAdvanceAt: ago(0.1),
        lastTranscriptAt: ago(30),
      }),
    ];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert — an unanchored anomaly lets any stale clearance read as current.
    should(result.anomalies[0]?.since).eql(ago(30));
  });

  it('should anchor a sus anomaly on the turn start when the signal was never seen', () => {
    // Arrange
    const sessions = [view('s1', { status: 'thinking', startedAt: ago(45), lastCounterAdvanceAt: ago(0.1) })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies[0]?.since).eql(ago(45));
  });

  it('should report no idle minutes for a sus think whose transcript never grew', () => {
    // Arrange
    const sessions = [view('s1', { status: 'thinking', lastCounterAdvanceAt: ago(0.1) })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['sus_thinking']);
    should(result.anomalies[0]?.idleMinutes).be.undefined();
  });

  it('should not also classify an unmonitored session as sus', () => {
    // Arrange
    const sessions = [
      view(
        's1',
        { status: 'thinking', startedAt: ago(120), lastCounterAdvanceAt: ago(0.1), lastTranscriptAt: ago(30) },
        {},
        { hasLiveMonitor: false },
      ),
    ];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['dead_monitor']);
  });

  it('should use the session tick when judging whether the work indicator is current', () => {
    // Arrange — 90s since the last counter advance is stale at a 30s tick but
    // current at a 60s tick.
    const state: WardenSessionState = {
      status: 'thinking',
      startedAt: ago(120),
      lastCounterAdvanceAt: ago(1.5),
      lastTranscriptAt: ago(30),
    };

    // Act
    const fastTick = detectAnomalies([view('s1', state, { intervalSeconds: 30 })], NOW, options);
    const slowTick = detectAnomalies([view('s1', state, { intervalSeconds: 60 })], NOW, options);

    // Assert
    should(fastTick.anomalies).be.empty();
    should(kinds(slowTick.anomalies)).eql(['sus_thinking']);
  });

  it('should flag a rate-limited session whose quota reset already passed', () => {
    // Arrange
    const resetAt = NOW - 60_000;
    const sessions = [view('s1', { status: 'rate_limited', quota: { resetAt } })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['quota_reset_passed']);
    should(result.anomalies[0]?.since).eql(new Date(resetAt).toISOString());
  });

  it.each([
    { label: 'a reset still in the future', quota: { resetAt: NOW + 60_000 } },
    { label: 'a non-finite reset', quota: { resetAt: Number.NaN } },
    { label: 'an unset reset serialised as zero', quota: { resetAt: 0 } },
    { label: 'no quota record', quota: undefined },
  ])('should leave a rate-limited session with $label alone', ({ quota }) => {
    // Arrange
    const sessions = [view('s1', { status: 'rate_limited', quota })];

    // Act
    const result = detectAnomalies(sessions, NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });
});

describe('anomaly fingerprints', () => {
  it('should be empty for a clean sweep', () => {
    // Arrange / Act
    const result = detectAnomalies([], NOW, options);

    // Assert
    should(result.fingerprint).eql('');
  });

  it('should be order-independent and ignore volatile fields', () => {
    // Arrange
    const left: WardenAnomaly = { kind: 'dead_monitor', sessionId: 'a', status: 'running', detail: 'x', since: ago(1) };
    const right: WardenAnomaly = { kind: 'unattended_question', sessionId: 'b', status: 'waiting', detail: 'y' };

    // Act / Assert
    should(fingerprintAnomalies([left, right])).eql(fingerprintAnomalies([right, left]));
    should(fingerprintAnomalies([left, right])).eql('dead_monitor:a|unattended_question:b');
  });

  it('should prefer a fleet key over the session id so one outage stays one item', () => {
    // Arrange
    const anomaly: WardenAnomaly = {
      kind: 'provider_unavailable',
      sessionId: 's1',
      fleetKey: 'provider:acme',
      provider: 'acme',
      affectedSessionIds: ['s1', 's2'],
      status: 'failed',
      detail: 'acme is refusing every request',
    };

    // Act / Assert
    should(fingerprintAnomalies([anomaly])).eql('provider_unavailable:provider:acme');
  });
});

/**
 * The detector's inputs, pinned.
 *
 * "The suspicion scan does not read Attention" was true by accident: nothing
 * passed a board in, and nothing would have failed if a later edit started to.
 * These assertions make the absence a property the compiler enforces, because a
 * session's own Attention becoming an input is the exact defect row 14 names —
 * a node would then be flagged for having asked a question, and the question
 * would be evidence of the fault it reported.
 */
type AgendaShaped<T> = Extract<keyof T, `agenda${string}` | `board${string}` | `needsHuman${string}`>;

describe('what the detector is allowed to see', () => {
  it('should declare no attention member anywhere in a session view', () => {
    // Arrange — a compile-time claim, asserted at runtime so it is a visible test.
    const free: [
      AgendaShaped<WardenSessionView>,
      AgendaShaped<WardenSessionConfig>,
      AgendaShaped<WardenSessionState>,
    ] extends [never, never, never]
      ? true
      : false = true;

    // Act / Assert
    should(free).be.true();
  });

  it('should reach the same verdict whether or not a board is smuggled in beside the view', () => {
    // Arrange — the type forbids it, so the smuggled board is planted past the type. If any code
    // path ever reads one, the two results diverge and this fails.
    const bare = view('s1', { status: 'awaiting_user', lastActivityAt: ago(600) });
    const smuggled = {
      ...bare,
      attention: { count: 3, items: [{ id: 'A1', subject: 'May I push?' }] },
      board: ['A1', 'A2'],
    } as WardenSessionView;

    // Act
    const without = detectAnomalies([bare], NOW, options);
    const with_ = detectAnomalies([smuggled], NOW, options);

    // Assert
    should(with_).eql(without);
    should(kinds(with_.anomalies)).eql(['unattended_question']);
  });
});

describe('anomaly subjects', () => {
  it('should name a stuck command by its process so a later turn does not make it news again', () => {
    // Arrange
    const anomaly = { kind: 'sus_subprocess' as const, since: ago(20), ledger: { subprocessKey: 'sleep-4242' } };

    // Act
    const early = anomalySubject(anomaly, { turn: 3, startedAt: ago(30) });
    const later = anomalySubject(anomaly, { turn: 9, startedAt: ago(30) });

    // Assert
    should(early).equal('cmd:sleep-4242');
    should(later).equal(early);
  });

  it('should fall back to the turn and the episode start when the command is unknown', () => {
    // Act
    const dated = anomalySubject(
      { kind: 'sus_subprocess', since: ago(20), ledger: { subprocessSince: '2026-07-30T11:00:00.000Z' } },
      { turn: 3 },
    );
    const bare = anomalySubject({ kind: 'sus_subprocess', since: undefined }, {});

    // Assert
    should(dated).equal('turn:3|since:2026-07-30T11:00:00.000Z');
    should(bare).equal('turn:?|since:?');
  });
});

describe('judging only silence this daemon observed', () => {
  // 2026-10-29 05:28: two minutes after a restart, three working ferrets read as "thinking with no output
  // for an hour" — the documents' transcript instant was from before the daemon was watching.
  const restarted = (observedMinutesAgo: number): WardenSessionView => ({
    ...view('s1', {
      status: 'thinking',
      startedAt: ago(120),
      lastCounterAdvanceAt: ago(0.1),
      lastTranscriptAt: ago(60),
    }),
    observedSince: ago(observedMinutesAgo),
  });

  it('should not flag a think as silent right after a restart', () => {
    // Act
    const result = detectAnomalies([restarted(2)], NOW, options);

    // Assert
    should(result.anomalies).be.empty();
  });

  it('should flag it once the daemon itself has watched the silence for the threshold', () => {
    // Act
    const result = detectAnomalies([restarted(20)], NOW, options);

    // Assert
    should(kinds(result.anomalies)).eql(['sus_thinking']);
    should(result.anomalies[0]?.idleMinutes).eql(20);
  });

  it('should floor the anchor at the later of the turn start and the first look', () => {
    // Act / Assert
    should(susAnchorMs(ago(120), ago(2))).eql(Date.parse(ago(2)));
    should(susAnchorMs(ago(2), ago(120))).eql(Date.parse(ago(2)));
    should(susAnchorMs(undefined, ago(2))).eql(Date.parse(ago(2)));
    should(susAnchorMs(ago(5), undefined)).eql(Date.parse(ago(5)));
    should(susAnchorMs(undefined, undefined)).be.undefined();
  });
});
