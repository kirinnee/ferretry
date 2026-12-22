import should from 'should';
import { DONE_IDLE_MS, DONE_REVIEW_WITHIN_MS } from '../../../../daemon/lib/index.ts';
import { isoFromMs } from '../../../../daemon/lib/time.ts';
import { enabled, harness } from '../../sweep-harness.ts';
import { doneWorld, idleFerret, MIN, START } from '../done-world.ts';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case lifecycle-6, "Reviewer never stops" (site-warden lifecycle.mdx). Test: "a reviewer writes its file and idles.
 * Stopped; lead told once." A reviewer that sent its lead a verdict for its PR's current head and went idle is asked at
 * five minutes idle and stopped within ten minutes of going idle; its lead is told once. The owner hears nothing.
 * Mirrors `done-check-service.test.ts` (which keeps the full set of refusals).
 */

const reviewer = () =>
  idleFerret({
    reviewer: true,
    idleSince: isoFromMs(START - DONE_IDLE_MS),
    task: { id: 'T2', category: 'active', prs: [{ number: 40, state: 'open' }] },
  });

proofScenario('lifecycle-6', 'a reviewer writes its file and idles', () => {
  proofTest('should stop it within ten minutes of going idle, tell its lead once, and the owner nothing', async () => {
    // Arrange: it went idle five minutes before the first look, with its verdict already sent.
    const world = doneWorld(reviewer());
    const subject = harness({ config: enabled() });

    // Act: a look every minute for a quarter of an hour.
    for (let tick = 0; tick <= 15; tick += 1) {
      await world.look();
      world.advance(MIN);
    }
    await subject.service.run({ force: false });

    // Assert
    should(world.asked).have.length(1);
    should(world.stopped).have.length(1);
    should((world.stopped[0]?.at ?? Infinity) - (START - DONE_IDLE_MS)).belowOrEqual(DONE_REVIEW_WITHIN_MS);
    should(world.told).have.length(1);
    should(world.told[0]).containDeep({ sessionId: 'f1', cause: { kind: 'finished' } });
    expectOwnerHeard(subject, none());
  });

  proofTest('should not stop a reviewer that has sent no verdict for the PR', async () => {
    // Arrange
    const world = doneWorld({
      ...reviewer(),
      reports: [{ text: 'still running tests, no verdict yet', originatedAtMs: START - 20 * MIN }],
    });
    const subject = harness({ config: enabled() });

    // Act
    for (let tick = 0; tick <= 15; tick += 1) {
      await world.look();
      world.advance(MIN);
    }
    await subject.service.run({ force: false });

    // Assert
    should(world.stopped).eql([]);
    should(world.told).eql([]);
    expectOwnerHeard(subject, none());
  });
});
