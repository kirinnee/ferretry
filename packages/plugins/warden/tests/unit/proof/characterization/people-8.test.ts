import { describe, it } from 'bun:test';
import should from 'should';
import { type WardenFleetSession, WardenAutoMoveService, ownerHoldReason } from '../../../../daemon/lib/index.ts';
import { credential, facts, runtime, tool } from '../../../support/pack.ts';
import { enabled, harness, session } from '../../sweep-harness.ts';
import { expectOwnerHeard, none, OwnerSink, runProofTest } from '../owner-sink.ts';

/**
 * CHARACTERIZATION of case people-8, "You took a screen" (site-warden people.mdx), NOT a scenario. Test: "a screen in
 * your hands with a stuck-looking pane. No action." The ferret is on a usage-limit screen and there is a login to move
 * it to, but it handed its terminal to the owner and has not been given it back: nothing moves, nothing is proposed,
 * and the owner is not asked about it.
 *
 * It cannot be a scenario yet: the scene needs the daemon to KNOW the ferret handed a terminal over, and production
 * hard-codes `surfaceAsked: async () => false` (`subsystem.ts`, the declared GAP: no 5.0 port says a terminal or browser
 * was handed to the owner). This test fakes that one fact (`surfaceAsked`) to pin the library's own rule, through the
 * sink's owner-facing ports. The case stays `pending` until the interactive gate (piece 38) puts the fact on a port; its
 * scenario then drives the production `ownerHold` wiring and replaces this file.
 * Copied from `owner-hold.test.ts` and `sweep-auto-move.test.ts` (the originals still run there).
 */

const limited = (): WardenFleetSession => {
  const view = session({ id: 's1', status: 'rate_limited', state: { quota: { resetAt: Date.parse('2099-01-01') } } });
  return { ...view, config: { ...view.config, agent: 'claude-a-wrapper', harness: 'claude' } };
};

/** The move service as the sweep runs it, with the library's owner-hold read over a terminal the ferret handed over. */
function mover(sink: OwnerSink, moved: string[]): WardenAutoMoveService {
  let memory: unknown;
  return new WardenAutoMoveService(
    sink.autoMovePorts({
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
      resume: async () => undefined,
      agentOf: async () => 'claude-a-wrapper',
      ledger: {
        read: async () => memory,
        write: async next => {
          memory = next;
        },
      },
      emit: async () => undefined,
      journal: { record: () => undefined },
    }),
  );
}

describe('people-8 today: a screen in the owner’s hands', () => {
  it('should take no action on a stuck-looking pane the owner holds: no move, no proposal, no word to the owner', async () => {
    await runProofTest('people-8 today', async () => {
      // Arrange
      const moved: string[] = [];
      const sink = new OwnerSink();
      const subject = harness({ config: enabled(), fleet: [limited()], autoMove: mover(sink, moved), sink });

      // Act
      await subject.service.run({ force: false });

      // Assert
      should(moved).eql([]);
      should(subject.remedies).eql([]);
      expectOwnerHeard(subject, none());
    });
  });
});
