import should from 'should';
import { type LivenessSample, type LivenessTarget, WardenLivenessMonitor } from '../../../../daemon/lib/index.ts';
import { enabled, harness, NOW, session } from '../../sweep-harness.ts';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case screens-15, "Retries look like progress" (site-warden screens.mdx). Test: "a stuck ferret while the daemon
 * retries a send every minute. Still found as stuck." Progress counts only the ferret's own work (its transcript, tokens
 * and counters), so a screen the daemon keeps redrawing is still a quiet ferret: nudged at the usual time, frozen after.
 */

const TICK_MS = 30_000;
const target: LivenessTarget = { id: 's1', status: 'running', turn: 1, mode: 'auto', waiting: false };

/** A real monitor over a ferret whose transcript never moves while the daemon's retry redraws its screen on every look. */
function retriedFerret() {
  let now = NOW;
  let look = 0;
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => [target],
      sample: async (): Promise<LivenessSample> => {
        look += 1;
        const pane = [
          '● Bash(make build)',
          '  ⎿  Error: exit 2',
          '',
          '─'.repeat(40),
          `❯ retrying the send (try ${String(look)})`,
          '─'.repeat(40),
          `  retry ${String(look)}`,
        ].join('\n');
        return { pane, paneHash: `retry-${String(look)}`, transcriptHash: 'same' };
      },
      nowMs: () => now,
    },
    TICK_MS / 1000,
  );
  monitor.arm();
  return {
    monitor,
    tick: async () => {
      const events = await monitor.tick({ nudgeAllowed: true });
      now += TICK_MS;
      return events;
    },
  };
}

proofScenario('screens-15', 'a stuck ferret while the daemon retries a send every minute', () => {
  proofTest('should still find it stuck, nudge it, and tell the owner nothing', async () => {
    // Arrange
    const quiet = retriedFerret();
    const found: string[] = [];
    const subject = harness({ config: enabled(), fleet: [session({ id: 's1' })] });

    // Act: 21 minutes of retries, a look every 30 s; the monitor's own events drive the reflex
    for (let tick = 0; tick <= 42; tick += 1) {
      const events = await quiet.tick();
      for (const event of events) found.push(`${String(tick)}:${event.kind}`);
      const nudges = events.filter(event => event.kind === 'nudge');
      if (nudges.length > 0)
        await subject.service.reflex(nudges.map(event => ({ ...event, sessionId: 's1' }) as never));
    }
    await subject.service.run({ force: false });

    // Assert
    should(found).eql(['10:nudge', '31:frozen']);
    should(quiet.monitor.frozenAt('s1')).not.equal(undefined);
    should(subject.remedies.map(remedy => [remedy.action, remedy.sessionId])).eql([['nudge', 's1']]);
    expectOwnerHeard(subject, none());
  });
});
