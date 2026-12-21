import should from 'should';
import { type LivenessTarget, WardenLivenessMonitor } from '../../../../daemon/lib/index.ts';
import { enabled, harness, NOW, session } from '../../sweep-harness.ts';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case people-6, "Waits on your decision" (site-warden people.mdx). Test: "a ferret waits on an open request. No nudge;
 * no second message." A ferret whose turn is over (its question is open for the owner) or that declared a wait is a
 * correct wait, not a stuck one: the monitor never nudges or freezes it however long it stays silent, and the sweep
 * acts on nothing and adds nothing to what the owner already holds.
 */

const TICK_MS = 30_000;

async function silentFor(target: LivenessTarget): Promise<string[]> {
  let now = NOW;
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => [target],
      sample: async () => ({ paneHash: 'same', transcriptHash: 'same' }),
      nowMs: () => now,
    },
    TICK_MS / 1000,
  );
  monitor.arm();
  const events: string[] = [];
  // 21 minutes of total silence: a plain quiet ferret is nudged at tick 10 and frozen at tick 31
  for (let tick = 0; tick <= 42; tick += 1) {
    events.push(...(await monitor.tick({ nudgeAllowed: true })).map(event => event.kind));
    now += TICK_MS;
  }
  return events;
}

proofScenario('people-6', 'a ferret waits on an open request', () => {
  const waits: readonly (readonly [string, Partial<LivenessTarget>])[] = [
    ['its question is open for the owner (needs input)', { turnState: 'needs-input' }],
    ['it declared a wait', { waiting: true }],
  ];
  for (const [what, extra] of waits)
    proofTest(`should neither nudge nor freeze it when ${what}, and add nothing for the owner`, async () => {
      // Arrange
      const target: LivenessTarget = { id: 's1', status: 'running', turn: 1, mode: 'auto', waiting: false, ...extra };
      const subject = harness({ config: enabled(), fleet: [session({ id: 's1' })] });

      // Act
      const events = await silentFor(target);
      await subject.service.run({ force: false });

      // Assert
      should(events).eql([]);
      should(subject.remedies).eql([]);
      expectOwnerHeard(subject, none());
    });
});
