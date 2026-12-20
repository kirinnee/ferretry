import should from 'should';
import type { WardenBoardPort, WardenBoardRead } from '../../../../daemon/lib/index.ts';
import { boardOf, orphanView } from '../../board-fixtures.ts';
import { enabled, harness, NOW, session } from '../../sweep-harness.ts';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case lifecycle-8, "Card with nobody" (site-warden lifecycle.mdx). Test: "a builder dies with an open card. Its lead is
 * told within one sweep." The owner hears nothing: the card's owner is told, not the person.
 * Copied from `sweep-orphans.test.ts` (the original still runs there).
 */

const board = (read: WardenBoardRead): WardenBoardPort => ({
  read: async () => read,
  focusCard: async () => undefined,
});

const worker = session({ id: 'worker', status: 'stopped' });
const lead = session({
  id: 'lead',
  status: 'awaiting_user',
  state: { lastActivityAt: new Date(NOW - 60_000).toISOString() },
});

proofScenario('lifecycle-8', 'a builder dies with an open card', () => {
  proofTest('should tell its lead within one sweep, and the owner nothing', async () => {
    // Arrange
    const subject = harness({ config: enabled(), fleet: [worker, lead], board: board(boardOf(orphanView())) });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.remedies.map(remedy => [remedy.action, remedy.sessionId])).eql([['nudge', 'lead']]);
    should(subject.remedies[0]?.detail).containEql('Your task &F1 "Board store" has no ferret working on it');
    expectOwnerHeard(subject, none());
  });
});
