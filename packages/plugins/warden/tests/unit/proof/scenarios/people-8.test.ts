import { describe, it } from 'bun:test';
import should from 'should';
import { type WardenFleetSession, WardenAutoMoveService, ownerHoldReason } from '../../../../daemon/lib/index.ts';
import { credential, facts, runtime, tool } from '../../../support/pack.ts';
import { enabled, harness, session } from '../../sweep-harness.ts';
import { expectOwnerHeard, none, OwnerSink } from '../owner-sink.ts';

/**
 * Case people-8, "You took a screen" (site-warden people.mdx). Test: "a screen in your hands with a stuck-looking pane.
 * No action." The ferret is on a usage-limit screen and there is a login to move it to, but it handed its terminal to
 * the owner and has not been given it back: nothing moves, nothing is proposed, and the owner is not asked about it.
 * Migrated from `owner-hold.test.ts` and `sweep-auto-move.test.ts`.
 */

const limited = (): WardenFleetSession => {
  const view = session({ id: 's1', status: 'rate_limited', state: { quota: { resetAt: Date.parse('2099-01-01') } } });
  return { ...view, config: { ...view.config, agent: 'claude-a-wrapper', harness: 'claude' } };
};

/** The move service as the sweep runs it, with the REAL owner-hold read: a terminal the ferret handed to the owner. */
function mover(sink: OwnerSink, moved: string[]): WardenAutoMoveService {
  let memory: unknown;
  return new WardenAutoMoveService({
    facts: async () =>
      facts({
        runtimes: [runtime('claude-a'), runtime('claude-b')],
        credentials: [credential('claude-a-login'), credential('claude-b-login')],
        tools: [tool('claude', true)],
      }),
    ownerHold: async sessionId =>
      await ownerHoldReason(
        {
          inputCardOpen: () => false,
          phoneApprovalOpen: () => false,
          planAwaitingOwner: () => false,
          heldSecrets: () => 0,
          surfaceAsked: async (_id, surface) => surface === 'terminal',
          state: async () => ({ id: sessionId, status: 'rate_limited', turn: 3 }),
        },
        sessionId,
      ),
    blockingJobs: async () => [],
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async sessionId => void moved.push(sessionId),
    propose: sink.proposeMove,
    resume: async () => undefined,
    agentOf: async () => 'claude-a-wrapper',
    ledger: {
      read: async () => memory,
      write: async next => {
        memory = next;
      },
    },
    notifyOwner: async () => undefined,
    emit: async () => undefined,
    journal: { record: () => undefined },
  });
}

describe('people-8: a screen in the owner’s hands', () => {
  it('should take no action on a stuck-looking pane the owner holds: no move, no proposal, no word to the owner', async () => {
    // Arrange
    const sink = new OwnerSink();
    const moved: string[] = [];
    const subject = harness({ config: enabled(), fleet: [limited()], autoMove: mover(sink, moved) });

    // Act
    await subject.service.run({ force: false });
    sink.fromSweep(subject);

    // Assert
    should(moved).eql([]);
    should(subject.remedies).eql([]);
    expectOwnerHeard(sink, none());
  });
});
