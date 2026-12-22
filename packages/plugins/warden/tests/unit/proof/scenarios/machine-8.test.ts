import should from 'should';
import type { BootRecoveryRow } from '../../../../contract/boot-recovery.ts';
import type { LeadRequest } from '../../../../daemon/lib/index.ts';
import { enabled, harness, NOW, session } from '../../sweep-harness.ts';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case machine-8, "Ghost ferrets after restart" (site-warden machine.mdx). Test: "restart with a stale list. No action
 * taken on a ghost." The daemon came back with a list that still names a ferret Ferrets no longer has. Its boot obligation
 * is asked of Ferrets itself (`current`), not of the stale list: the answer "gone" closes the obligation, nothing is
 * started, and nobody is told. The owner hears nothing.
 */

const diedAt = new Date(NOW - 60_000).toISOString();

proofScenario('machine-8', 'restart with a stale list', () => {
  proofTest(
    'should take no action on a ferret that is gone, close its obligation, and tell the owner nothing',
    async () => {
      // Arrange: the stale list says `ghost` died in the restart; Ferrets has no such ferret.
      const rows = new Map<string, BootRecoveryRow>([
        ['ghost', { ferret: 'ghost', askedAt: diedAt, bootId: 'boot-2', token: 'ghost-1', phase: 'owed' }],
      ]);
      const resumed: string[] = [];
      const told: LeadRequest[] = [];
      const subject = harness({
        config: enabled(),
        fleet: [session({ id: 'ghost', status: 'failed', state: { finishedAt: diedAt }, hasLiveMonitor: false })],
        revive: {
          current: async () => 'gone',
          recovery: {
            owed: async () => [...rows.values()],
            close: async row => void rows.delete(row.ferret),
            change: async () => true,
          },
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
            bootId: async () => 'boot-2',
            causes: async () => ({ kind: 'read', causes: [{ act: 'start', bootId: 'boot-1' }] }),
          },
          lead: async request => {
            told.push(request);
            return 'lead';
          },
        },
      });

      // Act: the first sweep after the restart, then another.
      await subject.service.run({ force: false });
      await subject.service.run({ force: false });

      // Assert
      should(resumed).eql([]);
      should(rows.size).equal(0);
      should(told).have.length(0);
      expectOwnerHeard(subject, none());
    },
  );
});
