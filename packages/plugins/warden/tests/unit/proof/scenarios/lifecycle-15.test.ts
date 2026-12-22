import should from 'should';
import type { LeadRequest } from '../../../../daemon/lib/index.ts';
import { enabled, harness, NOW, session } from '../../sweep-harness.ts';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case lifecycle-15, "Start or stop, no cause" (site-warden lifecycle.mdx). Test: "kill a ferret outside Ferretry. Marked
 * unwanted; one alert; revived once." A terminal killed from outside leaves a cause record that ends in the start and holds
 * no stop: nobody asked for it, so the Warden treats it as a crash, revives it once, and tells its lead once, saying so.
 * The owner hears nothing.
 */

const diedAt = new Date(NOW - 60_000).toISOString();
const killed = session({ id: 'worker', status: 'failed', state: { finishedAt: diedAt } });

function scene(causes: 'start-only' | 'stop-last') {
  const resumed: string[] = [];
  const told: LeadRequest[] = [];
  const subject = harness({
    config: enabled(),
    fleet: [killed],
    revive: {
      events: {
        read: async () => [
          { type: 'session.exited', time: diedAt, data: { status: 'failed', pane: 'gone', exitCode: null } },
        ],
        emit: async () => {},
      },
      resume: async id => {
        resumed.push(id);
        return { ok: true };
      },
      tmuxReady: async () => true,
      autoResume: async () => true,
      sleep: async () => {},
      journal: { record: () => {} },
      boot: {
        bootId: async () => 'boot-1',
        causes: async () => ({
          kind: 'read',
          causes: causes === 'start-only' ? [{ act: 'start', bootId: 'boot-1' }] : [{ act: 'stop', bootId: 'boot-1' }],
        }),
      },
      lead: async request => {
        told.push(request);
        return 'lead';
      },
    },
  });
  return { subject, resumed, told };
}

proofScenario('lifecycle-15', 'kill a ferret outside Ferretry', () => {
  proofTest('should mark it unwanted, revive it once and tell its lead once, and the owner nothing', async () => {
    // Arrange
    const { subject, resumed, told } = scene('start-only');

    // Act
    await subject.service.run({ force: false });
    await subject.service.run({ force: false });

    // Assert
    should(resumed).eql(['worker']);
    should(told).have.length(1);
    should(told[0]?.cause).containEql({ kind: 'died', unrecorded: true });
    expectOwnerHeard(subject, none());
  });

  proofTest('should revive nothing when the cause record says somebody stopped it', async () => {
    // Arrange
    const { subject, resumed, told } = scene('stop-last');

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(resumed).eql([]);
    should(told.filter(request => request.cause.kind === 'died' && request.cause.unrecorded === true)).have.length(0);
    expectOwnerHeard(subject, none());
  });
});
