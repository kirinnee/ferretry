import { describe, it } from 'bun:test';
import should from 'should';
import {
  type LivenessSample,
  type LivenessTarget,
  secondLook,
  susFindings,
  type WardenAnomaly,
  WardenLivenessMonitor,
} from '../../daemon/lib/index.ts';

/**
 * A real liveness monitor over a ferret at its prompt whose only live child is what Terminals reports: a concrete command (a key) or
 * just the background-terminal footer (no key) — through the monitor's own ledger to the stuck-command classifier.
 */

const NOW = Date.parse('2026-12-20T12:00:00.000Z');
const TICK = 30_000;
const OPTIONS = {
  susThinkingSeconds: 900,
  susSubprocessSeconds: 600,
  tickSeconds: 30,
  turnState: 'your-turn' as const,
};

const target: LivenessTarget = { id: 's1', status: 'running', turn: 1, mode: 'auto', waiting: false };

function ferret(sample: () => LivenessSample) {
  let now = NOW;
  const build = () => {
    const monitor = new WardenLivenessMonitor(
      { targets: async () => [target], sample: async () => sample(), nowMs: () => now },
      TICK / 1000,
    );
    monitor.arm();
    return monitor;
  };
  return {
    build,
    /** Ticks `count` times, then the stuck-command findings as of now. */
    run: async (monitor: WardenLivenessMonitor, count: number) => {
      for (let tick = 0; tick < count; tick += 1) {
        await monitor.tick({ nudgeAllowed: false });
        now += TICK;
      }
      return susFindings(monitor.ledger('s1') ?? {}, now, OPTIONS).map(finding => finding.kind);
    },
  };
}

const real: LivenessSample = {
  paneHash: 'same',
  transcriptHash: 'same',
  pane: '❯ \n  1 background terminal running',
  subprocessAlive: true,
  subprocessKey: 'pid:40',
};
const footerOnly: LivenessSample = { ...real, subprocessKey: undefined };

describe('a ferret at its prompt with a live child, through a real monitor', () => {
  it('should flag a real command beside the footer only after the capped extended limit', async () => {
    // Arrange
    const host = ferret(() => real);
    const monitor = host.build();

    // Act / Assert: 600 s is the usual limit, 1 200 s the extended one
    should(await host.run(monitor, 30)).eql([]);
    should(await host.run(monitor, 8)).eql([]);
    should(await host.run(monitor, 5)).eql(['sus_subprocess']);
  });

  it('should still flag a real command when some looks show only the footer', async () => {
    // Arrange: every third look misses the command
    let look = 0;
    const host = ferret(() => {
      look += 1;
      return look % 3 === 0 ? footerOnly : real;
    });
    const monitor = host.build();

    // Act / Assert: the same capped extended limit as with every look whole
    should(await host.run(monitor, 38)).eql([]);
    should(await host.run(monitor, 5)).eql(['sus_subprocess']);
  });

  it('should still flag a real command when long runs of looks show only the footer', async () => {
    // Arrange: seen once in every ten looks
    let look = 0;
    const host = ferret(() => {
      look += 1;
      return look % 10 === 1 ? real : footerOnly;
    });
    const monitor = host.build();

    // Act / Assert: the look that sees it again gives it its whole age
    should(await host.run(monitor, 51)).eql(['sus_subprocess']);
  });

  it('should not flag a command that ended just before its limit while the footer stays', async () => {
    // Arrange: last seen at 19 minutes (the limit is 20), then only the footer
    let sample = real;
    const host = ferret(() => sample);
    const monitor = host.build();
    should(await host.run(monitor, 39)).eql([]);

    // Act / Assert: from the first look whose last sight of the command is over two ticks old, through the kept episode and past it
    sample = footerOnly;
    await host.run(monitor, 2);
    for (let look = 0; look < 20; look += 1) should(await host.run(monitor, 1)).eql([]);
  });

  it('should never flag the footer alone, however long', async () => {
    // Arrange
    const host = ferret(() => footerOnly);
    const monitor = host.build();

    // Act / Assert
    should(await host.run(monitor, 400)).eql([]);
  });

  it('should end the episode when the real command becomes the footer, and start it from there', async () => {
    // Arrange
    let sample = real;
    const host = ferret(() => sample);
    const monitor = host.build();
    should(await host.run(monitor, 50)).eql(['sus_subprocess']);

    // Act
    sample = footerOnly;
    const after = await host.run(monitor, 10);

    // Assert
    should(after).eql([]);
    should(monitor.ledger('s1')?.subprocessKey).be.undefined();
    should(monitor.ledger('s1')?.subprocessSince).not.be.undefined();
  });

  it('should not read a footer that turns into a real command as one long episode', async () => {
    // Arrange
    let sample = footerOnly;
    const host = ferret(() => sample);
    const monitor = host.build();
    await host.run(monitor, 100);

    // Act
    sample = real;
    const right = await host.run(monitor, 3);

    // Assert: the real command is three ticks old, not fifty minutes
    should(right).eql([]);
    should(monitor.ledger('s1')?.subprocessKey).equal('pid:40');
  });

  it('should treat a screen that says zero background terminals, with no live child, as no child at all', async () => {
    // Arrange
    const host = ferret(() => ({
      paneHash: 'same',
      transcriptHash: 'same',
      pane: '0 background terminals running',
      subprocessAlive: false,
    }));
    const monitor = host.build();

    // Act / Assert
    should(await host.run(monitor, 100)).eql([]);
    should(monitor.ledger('s1')?.lastFooterOnlyAt).be.undefined();
  });

  it('should not hide a real command for ever across a monitor restart, and confirm it again only on a second sweep', async () => {
    // Arrange: the first monitor flagged it, and the sweep that followed told the owner (the sighting is persisted)
    const host = ferret(() => real);
    const first = host.build();
    should(await host.run(first, 50)).eql(['sus_subprocess']);
    const flag = (kind: WardenAnomaly['kind']): WardenAnomaly => ({
      kind,
      sessionId: 's1',
      status: 'running',
      detail: 'x',
      subject: 'cmd:pid:40',
    });
    const told = secondLook([flag('sus_subprocess')], ['s1|sus_subprocess|cmd:pid:40']);

    // Act: the daemon restarts; its new monitor has seen nothing yet
    const restarted = host.build();
    const justAfter = await host.run(restarted, 2);
    const gone = secondLook([], told.seen);
    const later = await host.run(restarted, 50);
    const firstAfter = secondLook([flag('sus_subprocess')], gone.seen);
    const secondAfter = secondLook([flag('sus_subprocess')], firstAfter.seen);

    // Assert: not flagged on the restart's first looks, flagged again once its own limit passes, told on the second sweep
    should(told.confirmed).have.length(1);
    should(justAfter).eql([]);
    should(later).eql(['sus_subprocess']);
    should(gone.seen).eql([]);
    should(firstAfter.confirmed).eql([]);
    should(secondAfter.confirmed).have.length(1);
  });
});
