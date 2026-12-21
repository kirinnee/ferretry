import should from 'should';
import { type LivenessTarget, WardenLivenessMonitor } from '../../../../daemon/lib/index.ts';
import { askQuestion, wardenAsks } from '../../../support/asks.ts';
import { at, enabled, harness, NOW, session } from '../../sweep-harness.ts';
import { exactlyOneRequest, expectOwnerHeard, none } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case people-6, "Waits on your decision" (site-warden people.mdx). Test: "a ferret waits on an open request. No nudge;
 * no second message." A ferret parked on a request that is open for the owner is a correct wait, not a stuck one: the
 * monitor never nudges or freezes it however long it stays silent, the sweep acts on nothing, and the owner hears
 * exactly the one request that already existed. The open request is a real ask in a real (fake) Asks store, and the
 * ferret is shown the way the fleet shows one with a question open: `awaiting_question`, turn state `needs-input`.
 */

const TICK_MS = 30_000;
const MINUTES = 21;

/** A silent look every tick for 21 minutes, the monitor's events collected. */
async function silentFor(target: LivenessTarget, clock: { now: number }): Promise<string[]> {
  const monitor = new WardenLivenessMonitor(
    {
      targets: async () => [target],
      sample: async () => ({ paneHash: 'same', transcriptHash: 'same' }),
      nowMs: () => clock.now,
    },
    TICK_MS / 1000,
  );
  monitor.arm();
  const events: string[] = [];
  // a plain quiet ferret is nudged at tick 10 and frozen at tick 31
  for (let tick = 0; tick <= (MINUTES * 60_000) / TICK_MS; tick += 1) {
    events.push(...(await monitor.tick({ nudgeAllowed: true })).map(event => event.kind));
    clock.now += TICK_MS;
  }
  return events;
}

proofScenario('people-6', 'a ferret waits on an open request', () => {
  proofTest('should leave a ferret alone while its own question is open, and add nothing for the owner', async () => {
    // Arrange: s1 raised a question nobody has answered, and the fleet shows it parked on it
    const { store, asks } = wardenAsks();
    await askQuestion(store, 's1');
    const clock = { now: NOW };
    const parked = session({
      id: 's1',
      status: 'awaiting_question',
      state: { turnState: 'needs-input', turnStateAt: at(0), lastActivityAt: at(0) },
    });
    const subject = harness({ config: enabled(), fleet: [parked], now: () => clock.now });
    await subject.sink.fromAsks(asks, ['ferret:s1']);
    const before = subject.sink.heard.map(entry => entry.key);
    should(before).have.length(1);

    // Act: a sweep, 21 minutes of silent looks, and a sweep again
    await subject.service.run({ force: false });
    const events = await silentFor(
      { id: 's1', status: 'awaiting_question', turn: 1, mode: 'auto', waiting: false, turnState: 'needs-input' },
      clock,
    );
    await subject.service.run({ force: false });
    await subject.sink.fromAsks(asks, ['ferret:s1']);

    // Assert: nothing nudged, frozen, fixed or spawned, and the one request is the original ask, unchanged
    should(events).eql([]);
    should(subject.remedies).eql([]);
    should(subject.spawns).eql([]);
    should(subject.raises).eql([]);
    should(subject.sink.heard.map(entry => entry.key)).eql(before);
    expectOwnerHeard(subject, exactlyOneRequest('yesno'));
  });

  proofTest(
    'should neither nudge nor freeze a ferret that declared a wait, and add nothing for the owner',
    async () => {
      // Arrange
      const clock = { now: NOW };
      const subject = harness({ config: enabled(), fleet: [session({ id: 's1' })], now: () => clock.now });

      // Act
      const events = await silentFor({ id: 's1', status: 'running', turn: 1, mode: 'auto', waiting: true }, clock);
      await subject.service.run({ force: false });

      // Assert
      should(events).eql([]);
      should(subject.remedies).eql([]);
      expectOwnerHeard(subject, none());
    },
  );
});
