import should from 'should';
import { DONE_ASK_MESSAGE } from '../../../../daemon/lib/index.ts';
import { enabled, harness } from '../../sweep-harness.ts';
import { doneWorld, IDLE_AT, idleFerret, MIN } from '../done-world.ts';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case lifecycle-5, "Done, never said so" (site-warden lifecycle.mdx). Test: "a merged PR and an idle ferret. Stopped
 * within 15 min." The ferret has sat idle for 15 minutes and its task's PR is merged: it is asked once whether it is done,
 * and when it does not answer within the reply window (10 minutes) it is stopped through Ferrets' conditional stop and its
 * lead is told once. The owner hears nothing: the check has no owner port.
 * Mirrors `done-check-service.test.ts` (which keeps the full set of refusals).
 */

proofScenario('lifecycle-5', 'a merged PR and an idle ferret', () => {
  proofTest('should ask once, stop it within 15 minutes, tell its lead once, and the owner nothing', async () => {
    // Arrange
    const world = doneWorld(idleFerret());
    const subject = harness({ config: enabled() });

    // Act: it goes idle at the start; a look every minute for half an hour.
    for (let tick = 0; tick <= 30; tick += 1) {
      await world.look();
      world.advance(MIN);
    }
    await subject.service.run({ force: false });

    // Assert
    should(world.asked).eql([`f1:${DONE_ASK_MESSAGE}`]);
    should(world.stopped).have.length(1);
    should(world.stopped[0]?.reason).containEql('its PR #12 is merged');
    should((world.stopped[0]?.at ?? Infinity) - IDLE_AT).belowOrEqual(15 * MIN);
    should((world.stopped[0]?.at ?? 0) - (world.askedAt[0] ?? Infinity)).aboveOrEqual(10 * MIN);
    should(world.told).have.length(1);
    should(world.told[0]).containDeep({ sessionId: 'f1', cause: { kind: 'finished' } });
    expectOwnerHeard(subject, none());
  });

  proofTest('should leave it alone while its PR is still open', async () => {
    // Arrange
    const world = doneWorld(
      idleFerret({ task: { id: 'T-f1', category: 'active', prs: [{ number: 12, state: 'open' }] } }),
    );
    const subject = harness({ config: enabled() });

    // Act
    for (let tick = 0; tick <= 30; tick += 1) {
      await world.look();
      world.advance(MIN);
    }
    await subject.service.run({ force: false });

    // Assert
    should(world.asked).eql([]);
    should(world.stopped).eql([]);
    should(world.told).eql([]);
    expectOwnerHeard(subject, none());
  });
});
