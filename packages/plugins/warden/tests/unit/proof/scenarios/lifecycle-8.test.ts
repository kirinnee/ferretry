import { describe, it } from 'bun:test';
import should from 'should';
import type { WardenBoardPort, WardenBoardRead } from '../../../../daemon/lib/index.ts';
import { boardOf, orphanView } from '../../board-fixtures.ts';
import { enabled, harness, NOW, session } from '../../sweep-harness.ts';
import { expectOwnerHeard, none, OwnerSink } from '../owner-sink.ts';

/**
 * Case lifecycle-8, "Card with nobody" (site-warden lifecycle.mdx). Test: "a builder dies with an open card. Its lead is
 * told within one sweep." The owner hears nothing: the card's owner is told, not the person.
 * Migrated from `sweep-orphans.test.ts`.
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

describe('lifecycle-8: a builder dies with an open card', () => {
  it('should tell its lead within one sweep, and the owner nothing', async () => {
    // Arrange
    const sink = new OwnerSink();
    const subject = harness({ config: enabled(), fleet: [worker, lead], board: board(boardOf(orphanView())) });

    // Act
    await subject.service.run({ force: false });
    sink.fromSweep(subject);

    // Assert
    should(subject.remedies.map(remedy => [remedy.action, remedy.sessionId])).eql([['nudge', 'lead']]);
    should(subject.remedies[0]?.detail).containEql('Your task &F1 "Board store" has no ferret working on it');
    expectOwnerHeard(sink, none());
  });
});
