import should from 'should';
import { DEFAULT_WARDEN_CONFIG } from '../../../../daemon/lib/protocol.ts';
import { credential, facts, runtime, tool } from '../../../support/pack.ts';
import { enabled, harness, NOW, session } from '../../sweep-harness.ts';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case limits-5, "Could not be moved" (site-warden limits.mdx). Test: "a move fails once. Retried on another login; no
 * card."
 */

const usage = { usage: { fiveHour: { usedPercent: 10 }, weekly: {} }, allowAutoMove: true as const };
const pack = facts({
  runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
  credentials: [
    credential('claude-a-login', { allowAutoMove: true }),
    credential('claude-b-login', usage),
    credential('claude-c-login', usage),
  ],
  tools: [tool('claude', true)],
});

const ferretOn = (agent: string) => {
  const view = session({ id: 's1', status: 'rate_limited', state: { quota: { resetAt: Date.parse('2099-01-01') } } });
  return { ...view, config: { ...view.config, agent, harness: 'claude' as const, model: 'exact-model' } };
};

proofScenario('limits-5', 'a move fails once', () => {
  proofTest('should be retried on another login, and ask the owner nothing', async () => {
    // Arrange: the move onto the first login fails.
    let clock = NOW;
    let agent = 'claude-a-wrapper';
    let ledger: unknown;
    const attempted: string[] = [];
    const subject = harness({
      config: enabled({ autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true } }),
      fleet: [ferretOn(agent)],
      now: () => clock,
      autoMove: {
        approvals: async () => ({ open: 0, rejected: false }),
        facts: async () => pack,
        launchOf: async () => ({ model: 'exact-model' }),
        agentOf: async () => agent,
        ownerHold: async () => undefined,
        blockingJobs: async () => [],
        stopJobs: async () => ({ stopped: [], survivors: [] }),
        move: async (_sessionId, request) => {
          attempted.push(request.agent);
          if (attempted.length === 1) throw new Error('the relaunch failed');
          agent = request.agent;
        },
        resume: async () => {},
        emit: async () => {},
        journal: { record: () => {} },
        ledger: {
          read: async () => ledger,
          write: async next => {
            ledger = next;
          },
        },
      },
    });
    await subject.service.run({ force: false });

    // Act: the next look after the pause.
    clock += 60 * 60_000;
    await subject.service.run({ force: false });

    // Assert
    should(attempted).have.length(2);
    should(attempted[1]).not.equal(attempted[0]);
    should(agent).equal(attempted[1]);
    expectOwnerHeard(subject, none());
  });

  proofTest(
    'should tell the owner nothing when the logins cannot be read on the failing try, and still rotate',
    async () => {
      // Arrange: the move onto the first login fails, and the logins cannot be read right then.
      let clock = NOW;
      let agent = 'claude-a-wrapper';
      let ledger: unknown;
      let unreadable = false;
      const attempted: string[] = [];
      const subject = harness({
        config: enabled({ autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true } }),
        fleet: [ferretOn(agent)],
        now: () => clock,
        autoMove: {
          approvals: async () => ({ open: 0, rejected: false }),
          facts: async () => {
            if (unreadable) throw new Error('the logins did not answer');
            return pack;
          },
          launchOf: async () => ({ model: 'exact-model' }),
          agentOf: async () => agent,
          ownerHold: async () => undefined,
          blockingJobs: async () => [],
          stopJobs: async () => ({ stopped: [], survivors: [] }),
          move: async (_sessionId, request) => {
            attempted.push(request.agent);
            if (attempted.length === 1) {
              unreadable = true;
              throw new Error('the relaunch failed');
            }
            agent = request.agent;
          },
          resume: async () => {},
          emit: async () => {},
          journal: { record: () => {} },
          ledger: {
            read: async () => ledger,
            write: async next => {
              ledger = next;
            },
          },
        },
      });
      await subject.service.run({ force: false });
      expectOwnerHeard(subject, none());

      // Act: the logins answer again at the next look after the pause.
      unreadable = false;
      clock += 60 * 60_000;
      await subject.service.run({ force: false });

      // Assert: unknown is not "none left": nothing was said, and the next login took it.
      should(attempted).have.length(2);
      should(agent).equal(attempted[1]);
      expectOwnerHeard(subject, none());
    },
  );
});
