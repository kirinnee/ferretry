import should from 'should';
import {
  STOP_CHECK_GRACE_MS,
  STOP_CHECK_REASON,
  WardenStopCheck,
  type LeadRequest,
  type StopCheckLook,
} from '../../../../daemon/lib/index.ts';
import { enabled, harness } from '../../sweep-harness.ts';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case lifecycle-4, "Stop needs two tries" (site-warden lifecycle.mdx). Test: "one child ignores its stop. It is stopped
 * by the check." A stop was attempted on two children; one obeyed, one stayed live. A grace later the stop check stops the
 * survivor once more, through Ferrets' own conditional stop, and leaves the one that ended alone. A survivor a person is
 * holding is never touched; its lead hears of it once. The owner hears nothing: the check has no owner port.
 * Mirrors `stop-check.test.ts` (which keeps the full set of refusals).
 */

const START = Date.parse('2026-12-19T12:00:00.000Z');

function scene(held: Readonly<Record<string, string>> = {}) {
  const states = new Map<string, StopCheckLook>([
    ['obedient', 'live'],
    ['stubborn', 'live'],
  ]);
  const stops: { ferret: string; reason: string }[] = [];
  const told: LeadRequest[] = [];
  let now = START;
  const check: WardenStopCheck = new WardenStopCheck({
    allowed: async () => true,
    look: async ferret => states.get(ferret) ?? 'unknown',
    survivor: async () => undefined,
    launchedSince: () => false,
    held: async ferret => held[ferret],
    stopIf: async (ferret, _launch, reason, confirm) => {
      if (states.get(ferret) === 'ended') return 'stopped';
      if (!(await confirm())) return 'declined';
      stops.push({ ferret, reason });
      states.set(ferret, 'ended');
      return 'stopped';
    },
    lead: async request => {
      told.push(request);
      return 'lead';
    },
    journal: { record: () => {} },
    nowMs: () => now,
  });
  return {
    states,
    stops,
    told,
    check,
    later: (ms: number) => {
      now += ms;
    },
    stopBoth: () => {
      // Ferrets says `ferret.stop_intent` for each; one child then ends, the other ignores it.
      check.stopping('obedient', 'stop', 'pane-obedient');
      check.stopping('stubborn', 'stop', 'pane-stubborn');
      states.set('obedient', 'ended');
    },
  };
}

proofScenario('lifecycle-4', 'one child ignores its stop', () => {
  proofTest('should stop the survivor once more after the grace, and the owner hears nothing', async () => {
    // Arrange
    const { check, stops, states, told, later, stopBoth } = scene();
    const subject = harness({ config: enabled() });
    stopBoth();

    // Act: one grace later the check looks again; a second look does not stop it a third time.
    later(STOP_CHECK_GRACE_MS);
    await check.check();
    later(STOP_CHECK_GRACE_MS);
    await check.check();
    await subject.service.run({ force: false });

    // Assert
    should(stops).eql([{ ferret: 'stubborn', reason: STOP_CHECK_REASON }]);
    should(states.get('stubborn')).equal('ended');
    should(told).have.length(0);
    expectOwnerHeard(subject, none());
  });

  proofTest('should leave a survivor a person holds alone, and tell its lead once', async () => {
    // Arrange
    const { check, stops, told, later, stopBoth } = scene({ stubborn: 'a person has the terminal open' });
    const subject = harness({ config: enabled() });
    stopBoth();

    // Act
    later(STOP_CHECK_GRACE_MS);
    await check.check();
    later(STOP_CHECK_GRACE_MS);
    await check.check();
    await subject.service.run({ force: false });

    // Assert
    should(stops).eql([]);
    should(told.filter(request => request.sessionId === 'stubborn')).have.length(1);
    expectOwnerHeard(subject, none());
  });
});
