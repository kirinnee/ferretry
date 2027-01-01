import { describe, it } from 'bun:test';
import should from 'should';
import {
  foldLivenessSample,
  type LivenessSample,
  type LivenessTrack,
  meaningfulPaneText,
  paneWorkCounters,
  reflexAssess,
  reflexSettingsFor,
  reflexStep,
  startTrack,
  textFingerprint,
  withLivenessLedger,
} from '../../daemon/lib/index.ts';

const NOW = Date.parse('2026-07-31T12:00:00.000Z');
const at = (seconds: number): string => new Date(NOW + seconds * 1000).toISOString();
const SETTINGS = { nudgeAfterSeconds: 300, frozenAfterSeconds: 900, tickSeconds: 30 };

/** A frame Claude Code paints while it works. */
const working = (elapsed: string, tokens: string): string =>
  `✢ Fixing… (${elapsed} · ↓ ${tokens} tokens · esc to interrupt)`;

describe('the work counters on a screen', () => {
  it('should read the elapsed time and the tokens from an active-work frame', () => {
    // Act / Assert
    should(paneWorkCounters(working('5m 45s', '17.2k'))).deepEqual({ elapsedSeconds: 345, tokens: 17_200 });
    should(paneWorkCounters(working('1h 2m 3s', '1,200'))).deepEqual({ elapsedSeconds: 3723, tokens: 1200 });
  });

  it('should read the harness’s own running clock, never static text that shows a duration: a finished line above, a draft or a task list below', () => {
    // Arrange
    const spinner = working('3m 2s', '9.1k');
    const finished = '  5 passed (45s)';
    const underneath = '> run it again after (45s';

    // Act / Assert: each way, and both, the spinner's clock is the one read
    should(paneWorkCounters([finished, '', spinner].join('\n'))).deepEqual({ elapsedSeconds: 182, tokens: 9100 });
    should(paneWorkCounters([spinner, '', underneath].join('\n'))).deepEqual({ elapsedSeconds: 182, tokens: 9100 });
    should(paneWorkCounters([finished, spinner, underneath].join('\n'))).deepEqual({
      elapsedSeconds: 182,
      tokens: 9100,
    });
  });

  it('should read the tokens of the spinner line, not a static count in a status line under it', () => {
    // Arrange: the status line below the spinner also says "tokens" (a context meter)
    const pane = [working('3m 2s', '9.1k'), '', '  ctx 120k tokens used'].join('\n');

    // Act / Assert
    should(paneWorkCounters(pane)).deepEqual({ elapsedSeconds: 182, tokens: 9100 });
  });

  it('should read the LAST of two work lines, and any clock only when the harness shows none of its own', () => {
    // Act / Assert
    should(paneWorkCounters([working('1m 0s', '1k'), working('1m 20s', '2k')].join('\n'))).deepEqual({
      elapsedSeconds: 80,
      tokens: 2000,
    });
    should(paneWorkCounters('✻ Working (esc to interrupt) 2 builds (7s)')).deepEqual({ elapsedSeconds: 7 });
  });

  it('should read whichever counter is there, and nothing from a screen that shows no work', () => {
    // Act / Assert
    should(paneWorkCounters('✻ Working… (esc to interrupt) 900 tokens')).deepEqual({ tokens: 900 });
    should(paneWorkCounters('✻ Working… (12s · esc to interrupt)')).deepEqual({ elapsedSeconds: 12 });
    should(paneWorkCounters('✻ Working… (esc to interrupt)')).be.undefined();
    should(paneWorkCounters('Total: (5s) 20 tokens')).be.undefined();
  });

  it('B188 should read a compaction as active work on any tick, as the terminals plugin reads it', () => {
    // A compaction's `·` and ASCII `*` frames carry a clock with no separator dot, so no other marker takes them.
    const frame = (line: string): string => `⏺ Done reading.\n\n${line}\n\n${'─'.repeat(40)}\n❯ \n${'─'.repeat(40)}`;

    // Act / Assert
    should(paneWorkCounters(frame('· Compacting conversation… (3s)'))).deepEqual({ elapsedSeconds: 3 });
    should(paneWorkCounters(frame('* Compacting conversation... (1m 12s)'))).deepEqual({ elapsedSeconds: 72 });
    should(paneWorkCounters(frame('✢ Compacting conversation… (2m 5s)'))).deepEqual({ elapsedSeconds: 125 });
    // Prose that merely starts "Compacting", and a status line far above the composer, are not work.
    should(paneWorkCounters(frame('· Compacting the notes… (3s)'))).be.undefined();
    should(paneWorkCounters(`· Compacting conversation… (3s)\n${'row\n'.repeat(13)}❯ `)).be.undefined();
  });
});

describe('folding a look into the ledger', () => {
  it('should take the first look as a baseline and stamp only what changed after it', () => {
    // Arrange
    const first = foldLivenessSample(undefined, { paneHash: 'a', transcriptHash: 't' }, 1, NOW);

    // Act
    const pane = foldLivenessSample(first, { paneHash: 'b', transcriptHash: 't' }, 1, NOW + 30_000);
    const transcript = foldLivenessSample(pane, { paneHash: 'b', transcriptHash: 'u' }, 1, NOW + 60_000);

    // Assert
    should(first.ledger).deepEqual({});
    should(first.anchorAt).equal(at(0));
    should(pane.ledger).deepEqual({ lastPaneChangeAt: at(30) });
    should(transcript.ledger).deepEqual({ lastPaneChangeAt: at(30), lastTranscriptAt: at(60) });
  });

  it('should credit counters only when they strictly advance, and tokens only when they climb', () => {
    // Arrange
    const start = foldLivenessSample(undefined, { pane: working('10s', '1.0k') }, 1, NOW);

    // Act
    const clock = foldLivenessSample(start, { pane: working('40s', '1.0k') }, 1, NOW + 30_000);
    const tokens = foldLivenessSample(clock, { pane: working('40s', '2.0k') }, 1, NOW + 60_000);
    const frozen = foldLivenessSample(tokens, { pane: working('40s', '2.0k') }, 1, NOW + 90_000);
    const blank = foldLivenessSample(frozen, { pane: 'nothing working here' }, 1, NOW + 120_000);

    // Assert
    should(clock.ledger).deepEqual({ lastCounterAdvanceAt: at(30), lastActiveWorkAt: at(30) });
    should(tokens.ledger).deepEqual({
      lastCounterAdvanceAt: at(60),
      lastTokenAdvanceAt: at(60),
      lastActiveWorkAt: at(60),
    });
    should(frozen.ledger).deepEqual({ ...tokens.ledger, lastActiveWorkAt: at(90) });
    should(blank.counters).deepEqual(frozen.counters);
  });

  it('should open a subprocess episode, keep it while alive, and close it the first tick it is gone', () => {
    // Arrange
    const seen = foldLivenessSample(undefined, { subprocessAlive: true }, 1, NOW);

    // Act
    const still = foldLivenessSample(seen, { subprocessAlive: true }, 1, NOW + 30_000);
    const unknown = foldLivenessSample(still, {}, 1, NOW + 60_000);
    const gone = foldLivenessSample(unknown, { subprocessAlive: false }, 1, NOW + 90_000);

    // Assert
    should(still.ledger).deepEqual({ lastSubprocessAt: at(30), subprocessSince: at(0), lastFooterOnlyAt: at(30) });
    should(unknown.ledger).deepEqual(still.ledger);
    should(gone.ledger).deepEqual({ lastSubprocessAt: at(30), lastFooterOnlyAt: at(30) });
  });

  it('should start every clock again on a new turn', () => {
    // Arrange
    const old = foldLivenessSample(
      { ...startTrack(1, NOW), paneHash: 'a', nudgedAt: at(0) },
      { paneHash: 'b' },
      1,
      NOW,
    );

    // Act
    const next = foldLivenessSample(old, { paneHash: 'c' }, 2, NOW + 30_000);

    // Assert
    should(next).deepEqual({ ledger: {}, turn: 2, anchorAt: at(30), frozenTicks: 0, paneHash: 'c' });
  });
});

describe('the reflex rule', () => {
  const quiet = (seconds: number, overrides: Partial<LivenessTrack> = {}): LivenessTrack => ({
    ...startTrack(1, NOW - seconds * 1000),
    ...overrides,
  });

  it('should leave a ferret alone while any life-sign is recent', () => {
    // Act
    const actual = reflexAssess(quiet(600, { ledger: { lastPaneChangeAt: at(-60) } }), NOW, SETTINGS, true);

    // Assert
    should(actual).match({ verdict: 'alive', quietSeconds: 60, strongQuietSeconds: 600 });
  });

  it('should nudge once after the nudge time, and freeze only after a nudge', () => {
    // Act / Assert
    should(reflexAssess(quiet(300), NOW, SETTINGS, true).verdict).equal('nudge');
    should(reflexAssess(quiet(1000), NOW, SETTINGS, true).verdict).equal('nudge');
    should(reflexAssess(quiet(600, { nudgedAt: at(-300) }), NOW, SETTINGS, true).verdict).equal('alive');
    should(reflexAssess(quiet(900, { nudgedAt: at(-600) }), NOW, SETTINGS, true).verdict).equal('frozen');
  });

  it('should freeze without waiting for a nudge the owner never allowed', () => {
    // Act / Assert
    should(reflexAssess(quiet(600), NOW, SETTINGS, false).verdict).equal('alive');
    should(reflexAssess(quiet(900), NOW, SETTINGS, false).verdict).equal('frozen');
  });

  it('should count a subprocess seen within two ticks as alive, and never a screen change as strong', () => {
    // Arrange
    const running = quiet(2000, { ledger: { lastSubprocessAt: at(-45) }, nudgedAt: at(-900) });
    const flicker = quiet(2000, { ledger: { lastPaneChangeAt: at(-1) }, nudgedAt: at(-900) });

    // Act / Assert
    should(reflexAssess(running, NOW, SETTINGS, true)).match({ verdict: 'alive', strongQuietSeconds: 0 });
    should(reflexAssess(flicker, NOW, SETTINGS, true).verdict).equal('frozen');
  });

  it('should read an unreadable anchor as now', () => {
    // Act / Assert
    should(reflexAssess({ ...quiet(0), anchorAt: 'garbage' }, NOW, SETTINGS, true).verdict).equal('alive');
  });
});

describe('a reflex step', () => {
  const quiet = (seconds: number, overrides: Partial<LivenessTrack> = {}): LivenessTrack => ({
    ...startTrack(1, NOW - seconds * 1000),
    ...overrides,
  });
  const options = { nudgeAllowed: true, suspended: false };

  it('should not carry a frozen mark made before the nudge (nudging was off) into the nudged episode', () => {
    // Act
    const actual = reflexStep(quiet(300, { frozenAt: at(-400) }), NOW, SETTINGS, options);

    // Assert
    should(actual.nudge).be.true();
    should(actual.track.frozenAt).be.undefined();
  });

  it('should nudge once and remember it', () => {
    // Act
    const actual = reflexStep(quiet(300), NOW, SETTINGS, options);

    // Assert
    should(actual).match({ nudge: true, frozen: false, track: { nudgedAt: at(0), frozenTicks: 0 } });
  });

  it('should confirm frozen on the second frozen tick, and report it once', () => {
    // Arrange
    const first = reflexStep(quiet(900, { nudgedAt: at(-600) }), NOW, SETTINGS, options);

    // Act
    const second = reflexStep(first.track, NOW + 30_000, SETTINGS, options);
    const third = reflexStep(second.track, NOW + 60_000, SETTINGS, options);

    // Assert
    should(first).match({ frozen: false, track: { frozenTicks: 1 } });
    should(second).match({ frozen: true, track: { frozenAt: at(30), frozenTicks: 2 } });
    should(third).match({ frozen: false, track: { frozenAt: at(30), frozenTicks: 3 } });
  });

  it('should end the episode when a strong life-sign returns, and keep it on mere flicker', () => {
    // Arrange
    const episode = { nudgedAt: at(-60), frozenAt: at(-30), frozenTicks: 2 };

    // Act
    const revived = reflexStep(
      quiet(2000, { ...episode, ledger: { lastTranscriptAt: at(-5) } }),
      NOW,
      SETTINGS,
      options,
    );
    const flicker = reflexStep(
      quiet(400, { ...episode, nudgedAt: at(-150), ledger: { lastPaneChangeAt: at(-5) } }),
      NOW,
      SETTINGS,
      options,
    );

    // Assert
    should(revived.track).not.have.properties(['nudgedAt', 'frozenAt']);
    should(revived.track.frozenTicks).equal(0);
    should(flicker.track).match({ nudgedAt: at(-150), frozenAt: at(-30), frozenTicks: 0 });
  });

  it('should never nudge or freeze a suspended ferret', () => {
    // Act
    const actual = reflexStep(quiet(5000, { nudgedAt: at(-4000) }), NOW, SETTINGS, { ...options, suspended: true });

    // Assert
    should(actual).match({ nudge: false, frozen: false });
  });
});

describe('the reflex times for a ferret', () => {
  it('should use its own times, the defaults otherwise, and keep frozen a tick after the nudge', () => {
    // Act / Assert
    should(reflexSettingsFor({}, 30)).deepEqual({ nudgeAfterSeconds: 300, frozenAfterSeconds: 900, tickSeconds: 30 });
    should(reflexSettingsFor({ nudgeAfterSeconds: 0, killAfterSeconds: 0 }, 30)).match({ nudgeAfterSeconds: 300 });
    should(reflexSettingsFor({ nudgeAfterSeconds: 120, killAfterSeconds: 600 }, 30)).match({
      nudgeAfterSeconds: 120,
      frozenAfterSeconds: 600,
    });
    should(reflexSettingsFor({ nudgeAfterSeconds: 600, killAfterSeconds: 300 }, 30)).match({ frozenAfterSeconds: 630 });
  });
});

describe('laying the ledger over a ferret’s state', () => {
  it('should take the later of each signal and the monitor’s subprocess episode alone', () => {
    // Arrange
    const state = {
      status: 'running' as const,
      lastTranscriptAt: at(-10),
      lastPaneAt: at(-100),
      subprocessSince: at(-500),
    };

    // Act
    const actual = withLivenessLedger(state, {
      lastTranscriptAt: at(-50),
      lastPaneChangeAt: at(-5),
      lastCounterAdvanceAt: at(-1),
    });

    // Assert
    should(actual).deepEqual({
      status: 'running',
      lastTranscriptAt: at(-10),
      lastPaneAt: at(-5),
      lastCounterAdvanceAt: at(-1),
    });
    should(withLivenessLedger(state, undefined)).equal(state);
  });

  it('should keep a still screen from being read as a turn that never ends while the judge of commands waits for its look', () => {
    const quiet = { lastMeaningfulPaneAt: at(-40) };
    should(withLivenessLedger({ status: 'running' }, quiet).frameQuietSince).equal(at(-40));
    const held = withLivenessLedger({ status: 'running' }, { ...quiet, commandHeld: true });
    should(held.frameQuietSince).be.undefined();
    should(held.lastMeaningfulPaneAt).equal(at(-40));
    should(held.commandHeld).be.true();
  });

  it('should carry the moment the pane last showed the working indicator, the later one winning', () => {
    // Act / Assert
    should(withLivenessLedger({ status: 'running' }, { lastActiveWorkAt: at(-1) }).lastActiveWorkAt).equal(at(-1));
    should(
      withLivenessLedger({ status: 'running', lastActiveWorkAt: at(-1) }, { lastActiveWorkAt: at(-9) })
        .lastActiveWorkAt,
    ).equal(at(-1));
  });
});

describe('what Terminals says a live child is', () => {
  it('should stamp a footer-only child and a concrete command apart, and drop neither when the other is seen', () => {
    // Act
    const footer = foldLivenessSample(undefined, { subprocessAlive: true }, 1, NOW);
    const real = foldLivenessSample(footer, { subprocessAlive: true, subprocessKey: 'pid:7' }, 1, NOW + 30_000);

    // Assert
    should(footer.ledger.lastFooterOnlyAt).equal(at(0));
    should(footer.ledger.lastRealChildAt).be.undefined();
    should(real.ledger.lastRealChildAt).equal(at(30));
    should(real.ledger.lastFooterOnlyAt).equal(at(0));
  });

  it('should stamp neither for a look with no live child, even where the screen says zero background terminals', () => {
    // Act
    const none = foldLivenessSample(
      undefined,
      { subprocessAlive: false, pane: '❯ \n  gpt-5 · 0 background terminals running' },
      1,
      NOW,
    );
    const unread = foldLivenessSample(none, {}, 1, NOW + 30_000);

    // Assert
    should(none.ledger.lastFooterOnlyAt).be.undefined();
    should(none.ledger.lastRealChildAt).be.undefined();
    should(unread.ledger.lastFooterOnlyAt).be.undefined();
  });

  it('should keep a real command’s episode through a short run of footer-only looks, and resume it when the same one is seen again', () => {
    // Arrange
    const key = 'pid:7';
    const fold = (from: LivenessTrack | undefined, sample: LivenessSample, seconds: number) =>
      foldLivenessSample(from, sample, 1, NOW + seconds * 1_000);
    const real = fold(undefined, { subprocessAlive: true, subprocessKey: key }, 0);

    // Act
    const missed = fold(real, { subprocessAlive: true }, 120);
    const atRest = fold(missed, { subprocessAlive: true }, 150);
    const back = fold(atRest, { subprocessAlive: true, subprocessKey: key }, 600);
    const late = fold(atRest, { subprocessAlive: true, subprocessKey: key }, 901);
    const gone = fold(atRest, { subprocessAlive: false }, 180);
    const afterGone = fold(gone, { subprocessAlive: true, subprocessKey: key }, 210);

    // Assert
    should(missed.ledger).match({ subprocessSince: at(0), subprocessKey: key, lastRealChildAt: at(0) });
    should(missed.ledger.lastFooterOnlyAt).be.undefined();
    should(atRest.ledger).match({ subprocessSince: at(150), lastFooterOnlyAt: at(150) });
    should(atRest.ledger.subprocessKey).be.undefined();
    should(back.ledger).match({ subprocessSince: at(0), subprocessKey: key, lastRealChildAt: at(600) });
    should(late.ledger.subprocessSince).equal(at(901));
    should(gone.realChildren).be.undefined();
    should(afterGone.ledger.subprocessSince).equal(at(210));
  });

  it('should not hand an old age to the same process id after a long time in which no look could read it', () => {
    // Arrange: seen once, then every look fails, so the episode stays open
    const key = 'pid:7';
    const fold = (from: LivenessTrack | undefined, sample: LivenessSample, seconds: number) =>
      foldLivenessSample(from, sample, 1, NOW + seconds * 1_000);
    const unread = fold(fold(undefined, { subprocessAlive: true, subprocessKey: key }, 0), {}, 600);

    // Act
    const soon = fold(unread, { subprocessAlive: true, subprocessKey: key }, 900);
    const late = fold(unread, { subprocessAlive: true, subprocessKey: key }, 901);

    // Assert
    should(unread.ledger.subprocessSince).equal(at(0));
    should(soon.ledger.subprocessSince).equal(at(0));
    should(late.ledger).match({ subprocessSince: at(901), subprocessKey: key, lastRealChildAt: at(901) });
    should(late.realChildren).eql([{ key, since: at(901), seenAt: at(901) }]);
  });

  it('should end the episode when a real command becomes a footer, and when a footer becomes a real command', () => {
    // Arrange
    const real = foldLivenessSample(undefined, { subprocessAlive: true, subprocessKey: 'pid:7' }, 1, NOW);
    const still = foldLivenessSample(real, { subprocessAlive: true, subprocessKey: 'pid:7' }, 1, NOW + 30_000);

    // Act
    const toFooter = foldLivenessSample(still, { subprocessAlive: true }, 1, NOW + 180_000);
    const stillFooter = foldLivenessSample(toFooter, { subprocessAlive: true }, 1, NOW + 210_000);
    const backToReal = foldLivenessSample(
      stillFooter,
      { subprocessAlive: true, subprocessKey: 'pid:9' },
      1,
      NOW + 240_000,
    );

    // Assert
    should(still.ledger.subprocessSince).equal(at(0));
    should(toFooter.ledger.subprocessSince).equal(at(180));
    should(toFooter.ledger.subprocessKey).be.undefined();
    should(stillFooter.ledger.subprocessSince).equal(at(180));
    should(backToReal.ledger.subprocessSince).equal(at(240));
    should(backToReal.ledger.subprocessKey).equal('pid:9');
  });

  it('should carry the later stamps over the state', () => {
    // Act / Assert
    should(withLivenessLedger({ status: 'running' }, { lastFooterOnlyAt: at(-1) }).lastFooterOnlyAt).equal(at(-1));
    should(
      withLivenessLedger({ status: 'running', lastFooterOnlyAt: at(-1) }, { lastFooterOnlyAt: at(-9) })
        .lastFooterOnlyAt,
    ).equal(at(-1));
    should(withLivenessLedger({ status: 'running' }, { lastRealChildAt: at(-2) }).lastRealChildAt).equal(at(-2));
  });
});

describe('the pane showing the harness at work', () => {
  it('should stamp every look at a pane that shows "esc to interrupt", and no look at one that does not', () => {
    // Arrange
    const first = foldLivenessSample(undefined, { pane: working('5m 1s', '1k') }, 1, NOW);

    // Act
    const again = foldLivenessSample(first, { pane: 'Done.\n❯ ' }, 1, NOW + 30_000);
    const busy = foldLivenessSample(again, { pane: working('5m 31s', '1k') }, 1, NOW + 60_000);

    // Assert
    should(first.ledger.lastActiveWorkAt).equal(at(0));
    should(again.ledger.lastActiveWorkAt).equal(at(0));
    should(busy.ledger.lastActiveWorkAt).equal(at(60));
  });
});

/** A Claude Code screen: some output, the spinner line, the composer and the status line under it. */
const claudeScreen = (output: string, spinner: string, statusClock: string): string =>
  [
    '⏺ Bash(gh pr checks --watch)',
    `  ⎿  ${output}`,
    '',
    spinner,
    '',
    '────────────────────────────────────────────────────────────── [Hadi] Ferretry ─',
    '❯ ',
    '────────────────────────────────────────────────────────────────────────────────',
    `  👤 dev │ 🤖 Opus 5.5 │ 📂 ferretry                                /rc`,
    `  ⏱ ${statusClock} │ 📊 13% (127k/1M) │ 💰 $1.99`,
    '  ⏵⏵ bypass permissions on · 1 shell',
  ].join('\n');

describe('what counts as the screen moving', () => {
  it('should mask the spinner, the elapsed clock and the status line', () => {
    // Arrange
    const before = claudeScreen('Running…', working('5m 45s', '17.2k'), '1s');
    const after = claudeScreen('Running…', '✶ Fixing… (5m 47s · ↓ 17.2k tokens · esc to interrupt)', '3s');

    // Act / Assert — only the harness's own animation changed.
    should(meaningfulPaneText(after)).equal(meaningfulPaneText(before));
    should(meaningfulPaneText(before)).not.containEql('Opus');
    should(meaningfulPaneText(before)).not.containEql('esc to interrupt');
  });

  it('should see new output as movement', () => {
    // Arrange
    const before = claudeScreen('27 pass, 1 pending', working('5m 45s', '17.2k'), '1s');
    const after = claudeScreen('28 pass, 0 pending', working('5m 47s', '17.2k'), '3s');

    // Act / Assert
    should(meaningfulPaneText(after)).not.equal(meaningfulPaneText(before));
  });

  it('should mask a tool’s own running clock', () => {
    // Act / Assert
    should(meaningfulPaneText('⎿  Running… (3m 2s)')).equal(meaningfulPaneText('⎿  Running… (3m 9s)'));
  });

  it('should fingerprint text stably and differently', () => {
    // Act / Assert
    should(textFingerprint('abc')).equal(textFingerprint('abc'));
    should(textFingerprint('abc')).not.equal(textFingerprint('abd'));
    should(textFingerprint('')).match(/^[0-9a-f]{8}$/u);
  });

  it('should stamp a meaningful change only when more than the animation moved', () => {
    // Arrange
    const first = foldLivenessSample(undefined, { pane: claudeScreen('a', working('1s', '1k'), '1s') }, 1, NOW);

    // Act
    const animated = foldLivenessSample(
      first,
      { pane: claudeScreen('a', working('31s', '1k'), '31s') },
      1,
      NOW + 30_000,
    );
    const moved = foldLivenessSample(
      animated,
      { pane: claudeScreen('b', working('61s', '1k'), '61s') },
      1,
      NOW + 60_000,
    );

    // Assert
    should(animated.ledger.lastMeaningfulPaneAt).be.undefined();
    should(moved.ledger.lastMeaningfulPaneAt).equal(at(60));
  });

  /** Looks every 30 s from `from`: the first carries the screen text, the rest only a hash that moves (or not). */
  const textThenHashes = (hashes: readonly string[]): LivenessTrack => {
    let track = foldLivenessSample(
      undefined,
      { pane: claudeScreen('a', working('1s', '1k'), '1s'), paneHash: 'h0' },
      1,
      NOW,
    );
    hashes.forEach((paneHash, index) => {
      track = foldLivenessSample(track, { paneHash }, 1, NOW + (index + 1) * 30_000);
    });
    return track;
  };

  it('should judge by the raw digest once a look carries no screen text, whatever an earlier look had', () => {
    // Arrange: a text look, then 12 minutes of looks with only a digest, a new one every time
    const hashes = Array.from({ length: 24 }, (_, index) => `h${String(index + 1)}`);
    const track = textThenHashes(hashes);

    // Act
    const actual = reflexAssess(track, NOW + 24 * 30_000, SETTINGS, true);

    // Assert: the digest keeps moving, so it is working
    should(track).not.have.property('meaningfulPaneKey');
    should(actual).match({ verdict: 'alive', quietSeconds: 0 });
  });

  it('should still call a digest that stopped moving quiet after a text look', () => {
    // Arrange: a text look, then 12 minutes of the same digest
    const track = textThenHashes(Array.from({ length: 24 }, () => 'h0'));

    // Act
    const actual = reflexAssess(track, NOW + 24 * 30_000, SETTINGS, true);

    // Assert
    should(actual.verdict).equal('nudge');
  });

  it('should nudge a screen whose text repeats while only the composer repaints', () => {
    // Arrange: every look carries text, the work text never moves, the digest does (composer / clock repaint)
    let track = foldLivenessSample(undefined, { pane: claudeScreen('same', '', '1s'), paneHash: 'h0' }, 1, NOW);
    for (let tick = 1; tick <= 24; tick += 1)
      track = foldLivenessSample(
        track,
        { pane: claudeScreen('same', '', `${String(tick)}s`), paneHash: `h${String(tick)}` },
        1,
        NOW + tick * 30_000,
      );

    // Act
    const actual = reflexAssess(track, NOW + 24 * 30_000, SETTINGS, true);

    // Assert
    should(track).have.property('meaningfulPaneKey');
    should(actual.verdict).equal('nudge');
  });

  /** One look every 30 s from NOW: `text` is a screen (work text, composer clock) or `hash` a digest only. */
  type Look = { readonly text: string; readonly hash: string } | { readonly hash: string };
  const fold = (looks: readonly Look[]): { track: LivenessTrack; nowMs: number } => {
    let track: LivenessTrack | undefined;
    looks.forEach((look, index) => {
      track = foldLivenessSample(
        track,
        'text' in look
          ? { pane: claudeScreen(look.text, '', `${String(index)}s`), paneHash: look.hash }
          : { paneHash: look.hash },
        1,
        NOW + index * 30_000,
      );
    });
    return { track: track as LivenessTrack, nowMs: NOW + (looks.length - 1) * 30_000 };
  };

  it('should not nudge on the first text frame after hash-only looks while the digest keeps changing', () => {
    // Arrange: 11 minutes of hash-only looks with a new digest each time, then the first text frame, still a new digest
    const looks: Look[] = Array.from({ length: 22 }, (_, index) => ({ hash: `h${String(index)}` }));
    looks.push({ text: 'work', hash: 'h22' });
    const { track, nowMs } = fold(looks);

    // Act
    const actual = reflexAssess(track, nowMs, SETTINGS, true);

    // Assert: a baseline frame has nothing to compare with, so the fresh digest still counts
    should(track.meaningfulCompared).be.undefined();
    should(actual).match({ verdict: 'alive', quietSeconds: 0 });
  });

  it('should keep judging the digest across a text frame, a missed capture, and a new baseline', () => {
    // Arrange: text, text (compared), a hash-only look that drops the key, then a text frame that is a baseline again
    const { track, nowMs } = fold([
      { text: 'a', hash: 'h0' },
      { text: 'a', hash: 'h1' },
      { hash: 'h2' },
      { text: 'a', hash: 'h3' },
    ]);

    // Act
    const actual = reflexAssess(track, nowMs, SETTINGS, true);

    // Assert
    should(track.meaningfulCompared).be.undefined();
    should(actual).match({ verdict: 'alive', quietSeconds: 0 });
  });

  it('should compare again from the second text frame after a missed capture', () => {
    // Arrange: a hash-only look, then ten minutes of text frames whose work text never moves while the composer repaints
    const looks: Look[] = [{ hash: 'h0' }];
    for (let tick = 1; tick <= 20; tick += 1) looks.push({ text: 'same', hash: `h${String(tick)}` });
    const { track, nowMs } = fold(looks);

    // Act
    const actual = reflexAssess(track, nowMs, SETTINGS, true);

    // Assert: two comparable frames exist, so the repaint is not a life sign
    should(track.meaningfulCompared).equal(true);
    should(actual.verdict).equal('nudge');
  });

  it('should nudge on time once two consecutive text frames show only a composer repaint', () => {
    // Arrange: text, text — the proof scenario; the quiet clock runs from the track's start
    const looks: Look[] = [];
    for (let tick = 0; tick <= 10; tick += 1) looks.push({ text: 'same', hash: `h${String(tick)}` });
    const { track, nowMs } = fold(looks);

    // Act
    const actual = reflexAssess(track, nowMs, SETTINGS, true);

    // Assert
    should(track.meaningfulCompared).equal(true);
    should(actual).match({ verdict: 'nudge', quietSeconds: 300 });
  });

  it('should stay alive while compared text frames keep showing new work', () => {
    // Arrange
    const looks: Look[] = [];
    for (let tick = 0; tick <= 20; tick += 1) looks.push({ text: `line ${String(tick)}`, hash: `h${String(tick)}` });
    const { track, nowMs } = fold(looks);

    // Act / Assert
    should(reflexAssess(track, nowMs, SETTINGS, true)).match({ verdict: 'alive', quietSeconds: 0 });
  });

  it('should clear the comparison when a look carries no screen text', () => {
    // Arrange: two text frames, then a hash-only look
    const { track } = fold([{ text: 'a', hash: 'h0' }, { text: 'a', hash: 'h1' }, { hash: 'h2' }]);

    // Act / Assert
    should(track).not.have.property('meaningfulPaneKey');
    should(track).not.have.property('meaningfulCompared');
  });
});

describe('one command after another', () => {
  const looks = (steps: readonly (readonly [number, string, string?])[]): LivenessTrack =>
    steps.reduce<LivenessTrack | undefined>(
      (from, [second, pid, transcriptHash]) =>
        foldLivenessSample(
          from,
          {
            subprocessAlive: true,
            subprocessKey: `pid:${pid}`,
            ...(transcriptHash === undefined ? {} : { transcriptHash }),
          },
          1,
          NOW + second * 1_000,
        ),
      undefined,
    ) as LivenessTrack;
  const every30 = (until: number, pid: (look: number) => string) =>
    Array.from({ length: until / 30 + 1 }, (_, look) => [look * 30, pid(look)] as const);

  it('should keep the clock of a command while a younger one passes by, for one look or at every second one', () => {
    should(looks([...every30(900, () => '10'), [930, '77']]).ledger).match({
      subprocessSince: at(0),
      subprocessKey: 'pid:10',
      lastRealChildAt: at(930),
    });
    should(looks([...every30(900, () => '10'), [930, '77'], [960, '10']]).ledger.subprocessSince).equal(at(0));
    const flicker = looks(every30(1_200, look => (look % 2 === 0 ? '10' : String(100 + look))));
    should(flicker.ledger).match({ subprocessSince: at(0), subprocessKey: 'pid:10' });
  });

  it('should give a command that takes the place of another its own clock: at once with a transcript that moved, else after two minutes', () => {
    should(
      looks([
        [0, '10', 'a'],
        [30, '10', 'a'],
        [60, '11', 'b'],
      ]).ledger,
    ).match({
      subprocessSince: at(60),
      subprocessKey: 'pid:11',
    });
    // Two minutes after the old one was last seen it is the one in front, since it was FIRST seen.
    const alone = [
      [0, '10'],
      [30, '10'],
      [60, '11'],
      [90, '11'],
      [120, '11'],
      [150, '11'],
    ] as const;
    should(looks(alone).ledger).match({ subprocessSince: at(0), subprocessKey: 'pid:10' });
    should(looks([...alone, [180, '11']]).ledger).match({ subprocessSince: at(60), subprocessKey: 'pid:11' });
  });

  it('should give a command that was behind another for a while its own clock back, and none after a quarter of an hour', () => {
    const back = (from: number, until: number) =>
      looks([[0, '10'], ...every30(until, look => (look * 30 < from ? '11' : '10')).slice(1)]).ledger;
    should(back(600, 600)).match({ subprocessSince: at(0), subprocessKey: 'pid:10' });
    // Its number may be another program's by then: it counts from when it is seen again, once the other one is gone.
    should(back(930, 1_050)).match({ subprocessSince: at(930), subprocessKey: 'pid:10' });
  });

  it('should start a new episode when a different command is the one running and the transcript moved', () => {
    // Arrange
    const first = foldLivenessSample(undefined, { subprocessAlive: true, subprocessKey: 'pid:10' }, 1, NOW);
    const same = foldLivenessSample(
      first,
      { subprocessAlive: true, subprocessKey: 'pid:10', transcriptHash: 'a' },
      1,
      NOW + 30_000,
    );

    // Act
    const other = foldLivenessSample(
      same,
      { subprocessAlive: true, subprocessKey: 'pid:11', transcriptHash: 'b' },
      1,
      NOW + 60_000,
    );

    // Assert
    should(same.ledger).match({ subprocessSince: at(0), subprocessKey: 'pid:10' });
    should(other.ledger).match({ subprocessSince: at(60), subprocessKey: 'pid:11', lastSubprocessAt: at(60) });
  });

  it('should close the episode and forget its command once nothing runs', () => {
    // Arrange
    const running = foldLivenessSample(undefined, { subprocessAlive: true, subprocessKey: 'pid:10' }, 1, NOW);

    // Act
    const gone = foldLivenessSample(running, { subprocessAlive: false }, 1, NOW + 30_000);

    // Assert
    should(gone.ledger).not.have.property('subprocessSince');
    should(gone.ledger).not.have.property('subprocessKey');
  });

  it('should start a leftover’s clock only once nothing of the agent’s own runs beside it', () => {
    // Arrange
    const busy = foldLivenessSample(undefined, { subprocessAlive: true, leftoverBrowser: true }, 1, NOW);

    // Act
    const idle = foldLivenessSample(busy, { subprocessAlive: false, leftoverBrowser: true }, 1, NOW + 30_000);

    // Assert
    should(busy).not.have.property('leftoverBrowserSince');
    should(idle.leftoverBrowserSince).equal(at(30));
  });

  it('should remember since when a leftover browser has run, and forget it once it is gone', () => {
    // Arrange
    const seen = foldLivenessSample(undefined, { subprocessAlive: false, leftoverBrowser: true }, 1, NOW);
    const still = foldLivenessSample(seen, { subprocessAlive: false, leftoverBrowser: true }, 1, NOW + 30_000);

    // Act
    const gone = foldLivenessSample(still, { subprocessAlive: false }, 1, NOW + 60_000);
    const unread = foldLivenessSample(still, {}, 1, NOW + 60_000);

    // Assert
    should(still.leftoverBrowserSince).equal(at(0));
    should(gone).not.have.property('leftoverBrowserSince');
    should(unread.leftoverBrowserSince).equal(at(0));
  });
});
