import { describe, it } from 'bun:test';
import should from 'should';
import {
  compactionOpen,
  ferretChecks,
  foldPace,
  GRACE_AFTER_COMPACTION_SECONDS,
  GRACE_AFTER_LAUNCH_SECONDS,
  graceUntilMs,
  HUNG_FLOOR_SECONDS,
  hungAfterSeconds,
  MIN_PACE_SAMPLES,
  notReadyReason,
  type Pace,
  type PaceTrack,
  startedCheck,
  strongStamp,
} from '../../daemon/lib/checks.ts';

const NOW = Date.parse('2026-12-19T20:00:00.000Z');
const at = (seconds: number): string => new Date(NOW + seconds * 1000).toISOString();

describe('the strongest life sign of a ledger', () => {
  it('should be the newest of the transcript, token and counter stamps, and none when there are none', () => {
    // Act / Assert
    should(strongStamp({})).be.undefined();
    should(strongStamp({ lastTranscriptAt: at(10), lastTokenAdvanceAt: at(30), lastCounterAdvanceAt: at(20) })).equal(
      at(30),
    );
    // A screen change and a subprocess are not strong signs.
    should(strongStamp({ lastPaneChangeAt: at(50), lastSubprocessAt: at(60) })).be.undefined();
    should(strongStamp({ lastTranscriptAt: 'not a time' })).be.undefined();
  });
});

describe("a ferret's own pace", () => {
  it('should learn a gap from two strong life signs of the same turn, and average the next ones', () => {
    // Arrange
    const first = foldPace(undefined, { lastTranscriptAt: at(0) }, 1);

    // Act
    const second = foldPace(first, { lastTranscriptAt: at(100) }, 1);
    const third = foldPace(second, { lastTranscriptAt: at(300) }, 1);

    // Assert
    should(first).deepEqual({ turn: 1, lastStrongAt: at(0) });
    should(second.pace).deepEqual({ gapSeconds: 100, samples: 1 });
    should(third.pace?.samples).equal(2);
    should(third.pace?.gapSeconds).be.approximately(130, 0.001);
  });

  it('should keep the pace and measure nothing across a turn, where the idle time is the owner’s', () => {
    // Arrange
    const learned: PaceTrack = { turn: 1, lastStrongAt: at(0), pace: { gapSeconds: 60, samples: 3 } };

    // Act
    const next = foldPace(learned, { lastTranscriptAt: at(3600) }, 2);

    // Assert
    should(next).deepEqual({ turn: 2, lastStrongAt: at(3600), pace: { gapSeconds: 60, samples: 3 } });
  });

  it('should change nothing when no new sign arrived or the ledger holds none', () => {
    // Arrange
    const learned: PaceTrack = { turn: 1, lastStrongAt: at(100), pace: { gapSeconds: 60, samples: 3 } };

    // Act / Assert
    should(foldPace(learned, { lastTranscriptAt: at(100) }, 1)).deepEqual(learned);
    should(foldPace(learned, { lastTranscriptAt: at(40) }, 1)).deepEqual(learned);
    should(foldPace(learned, {}, 1)).deepEqual(learned);
    should(foldPace(learned, {}, 2)).deepEqual({ turn: 2, pace: learned.pace });
    should(foldPace(undefined, {}, 1)).deepEqual({ turn: 1 });
    should(foldPace({ turn: 1 }, { lastTranscriptAt: at(5) }, 1)).deepEqual({ turn: 1, lastStrongAt: at(5) });
  });

  it('should preserve a slow ferret’s measured gap without an invented ceiling', () => {
    // Arrange
    const first = foldPace(undefined, { lastTranscriptAt: at(0) }, 1);

    // Act
    const stalled = foldPace(first, { lastTranscriptAt: at(10 * 3600) }, 1);

    // Assert
    should(stalled.pace?.gapSeconds).equal(10 * 3600);
  });

  it('should call a ferret hung only on a pace it has learned, at three gaps with a ten minute floor', () => {
    // Arrange
    const pace = (gapSeconds: number, samples = MIN_PACE_SAMPLES): Pace => ({ gapSeconds, samples });

    // Act / Assert
    should(hungAfterSeconds(undefined)).be.undefined();
    should(hungAfterSeconds(pace(60, MIN_PACE_SAMPLES - 1))).be.undefined();
    should(hungAfterSeconds(pace(30))).equal(HUNG_FLOOR_SECONDS);
    should(hungAfterSeconds(pace(15 * 60))).equal(45 * 60);
    should(hungAfterSeconds(pace(50 * 60))).equal(150 * 60);
  });
});

describe('the started check', () => {
  it('should be in grace for three minutes after a launch and two after a compaction, the later window winning', () => {
    // Act / Assert
    should(graceUntilMs({})).be.undefined();
    should(graceUntilMs({ launchedAtMs: NOW })).equal(NOW + GRACE_AFTER_LAUNCH_SECONDS * 1000);
    should(graceUntilMs({ compactedAtMs: NOW })).equal(NOW + GRACE_AFTER_COMPACTION_SECONDS * 1000);
    should(graceUntilMs({ launchedAtMs: NOW, compactedAtMs: NOW + 120_000 })).equal(NOW + 240_000);
    should(startedCheck({ nowMs: NOW + 60_000, launchedAtMs: NOW, firstSign: false })).deepEqual({
      state: 'grace',
      untilMs: NOW + 180_000,
    });
    should(startedCheck({ nowMs: NOW + 60_000, launchedAtMs: NOW, firstSign: true }).state).equal('grace');
  });

  it('should say started once the window passed and the ferret showed life, and not started when it never did', () => {
    // Act / Assert
    should(startedCheck({ nowMs: NOW + 181_000, launchedAtMs: NOW, firstSign: true })).deepEqual({ state: 'started' });
    should(startedCheck({ nowMs: NOW + 181_000, launchedAtMs: NOW, firstSign: false })).deepEqual({
      state: 'not-started',
    });
    // A launch this run never heard of has no window.
    should(startedCheck({ nowMs: NOW, firstSign: true })).deepEqual({ state: 'started' });
  });
});

describe('the ready check', () => {
  it('should be ready with nothing asked, and say why it is not for a prompt, a dialog, a permission or a question', () => {
    // Act / Assert
    should(notReadyReason({ turnState: 'working' })).be.undefined();
    should(notReadyReason({})).be.undefined();
    const waiting = 'it is waiting on a prompt, a dialog or a permission';
    should(notReadyReason({ turnState: 'needs-input' })).equal(waiting);
    should(notReadyReason({ permissionRequest: {} })).equal(waiting);
    should(notReadyReason({ dialog: {} })).equal(waiting);
    should(notReadyReason({ prompt: 'Yes/No' })).equal(waiting);
  });

  it('should not be ready while a compaction runs, and be ready again once its window ends', () => {
    // Act / Assert
    should(notReadyReason({ compacting: true })).equal('it is compacting its conversation');
    should(compactionOpen({ nowMs: NOW })).be.false();
    should(compactionOpen({ nowMs: NOW + 60_000, compactedAtMs: NOW })).be.true();
    should(compactionOpen({ nowMs: NOW + 121_000, compactedAtMs: NOW })).be.false();
  });
});

describe('all three checks of one ferret', () => {
  it('should answer started, progress and ready together, a ferret with progress still not being ready', () => {
    // Arrange
    const pace: Pace = { gapSeconds: 60, samples: MIN_PACE_SAMPLES };

    // Act
    const checks = ferretChecks({ nowMs: NOW, firstSign: false }, { lastTranscriptAt: at(-60) }, pace, {
      dialog: {},
    });

    // Assert
    should(checks).deepEqual({
      started: { state: 'started' },
      progress: { quietSeconds: 60, hungAfterSeconds: HUNG_FLOOR_SECONDS, hung: false },
      ready: { ready: false, reason: 'it is waiting on a prompt, a dialog or a permission' },
    });
  });

  it('should call a ferret hung past its own limit, and hold judgement without a learned pace or a sign', () => {
    // Arrange
    const pace: Pace = { gapSeconds: 60, samples: MIN_PACE_SAMPLES };

    // Act
    const hung = ferretChecks({ nowMs: NOW, firstSign: true }, { lastTranscriptAt: at(-700) }, pace, {});
    const unlearned = ferretChecks({ nowMs: NOW, firstSign: true }, { lastTranscriptAt: at(-700) }, undefined, {});
    const blank = ferretChecks({ nowMs: NOW, firstSign: false }, undefined, undefined, {});

    // Assert
    should(hung.progress.hung).be.true();
    should(unlearned.progress).deepEqual({ quietSeconds: 700, hung: false });
    should(blank).deepEqual({
      started: { state: 'not-started' },
      progress: { hung: false },
      ready: { ready: true },
    });
  });

  it('should read a compaction in grace as not ready, unless the caller says otherwise', () => {
    // Act
    const during = ferretChecks({ nowMs: NOW, compactedAtMs: NOW - 30_000, firstSign: true }, undefined, undefined, {});
    const said = ferretChecks({ nowMs: NOW, compactedAtMs: NOW - 30_000, firstSign: true }, undefined, undefined, {
      compacting: false,
    });

    // Assert
    should(during.ready).deepEqual({ ready: false, reason: 'it is compacting its conversation' });
    should(during.started.state).equal('grace');
    should(said.ready).deepEqual({ ready: true });
  });
});
