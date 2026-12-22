import should from 'should';
import type { BootRecoveryRow } from '../../../../contract/boot-recovery.ts';
import { enabled, harness, NOW, session } from '../../sweep-harness.ts';
import { expectOwnerHeard, none } from '../owner-sink.ts';
import { proofScenario, proofTest } from '../proof-kit.ts';

/**
 * Case lifecycle-14, "Machine restarted" (site-warden lifecycle.mdx). Test: "reboot with 5 running, 2 stopped by you, 1
 * mid-build. Only the 5 return; the builder is told its build was cut." Read as seven ferrets that were on the machine:
 * five running (one of them mid-build, a shell call still open) and two a person stopped. Every one looks dead after the
 * restart, so the cause record decides: a start under the earlier boot is lost to the reboot, a stop is somebody's choice.
 * The owner hears nothing: a revive after a reboot is the machine's own business, and the leads are told, not the person.
 */

const diedAt = new Date(NOW - 60_000).toISOString();
const running = ['lead', 'worker-1', 'worker-2', 'builder', 'worker-3'];
const stopped = ['stopped-1', 'stopped-2'];

const dead = (id: string) => session({ id, status: 'failed', state: { finishedAt: diedAt }, hasLiveMonitor: false });

proofScenario('lifecycle-14', 'reboot with five running, two stopped by you, one mid-build', () => {
  proofTest(
    'should bring back only the five, tell the builder its build was cut, and tell the owner nothing',
    async () => {
      // Arrange: the machine restarted (boot-1 to boot-2); the two stops are the last word in their cause records.
      const resumed: { id: string; message: string }[] = [];
      const fleet = new Map([...running, ...stopped].map(id => [id, dead(id)]));
      // Core's boot pass owes every ferret that was on the machine: the stop record, not the fixture, keeps the two stopped.
      const rows = new Map<string, BootRecoveryRow>(
        [...running, ...stopped].map(id => [
          id,
          { ferret: id, askedAt: diedAt, bootId: 'boot-2', token: `${id}-1`, phase: 'owed' },
        ]),
      );
      const subject = harness({
        config: enabled(),
        fleet: [...fleet.values()],
        revive: {
          current: async id => fleet.get(id) ?? 'gone',
          recovery: {
            owed: async () => [...rows.values()],
            close: async row => void rows.delete(row.ferret),
            change: async (row, phase, word) => {
              rows.set(row.ferret, { ...row, phase, ...(word === undefined ? {} : { word }) });
              return true;
            },
          },
          spendHeld: async () => undefined,
          ownerHold: async () => undefined,
          events: {
            read: async () => [
              { type: 'session.exited', time: diedAt, data: { status: 'failed', pane: 'gone', exitCode: null } },
            ],
            emit: async () => {},
          },
          resume: async (id, message) => {
            resumed.push({ id, message });
            fleet.set(id, session({ id, status: 'running' }));
            return { ok: true };
          },
          tmuxReady: async () => true,
          autoResume: async () => true,
          sleep: async () => {},
          journal: { record: () => {} },
          boot: {
            bootId: async () => 'boot-2',
            causes: async id => ({
              kind: 'read',
              causes: stopped.includes(id)
                ? [
                    { act: 'start', bootId: 'boot-1' },
                    { act: 'stop', bootId: 'boot-1' },
                  ]
                : [{ act: 'start', bootId: 'boot-1' }],
            }),
          },
          cutCommand: async id => (id === 'builder' ? { program: 'bun' } : undefined),
        },
      });

      // Act: the first sweep after the restart, then another.
      await subject.service.run({ force: false });
      await subject.service.run({ force: false });

      // Assert
      should(resumed.map(entry => entry.id).sort()).eql([...running].sort());
      for (const entry of resumed) should(entry.message).containEql('the machine restarted');
      const cut = resumed.filter(entry => entry.message.includes('A shell call to bun was open'));
      should(cut.map(entry => entry.id)).eql(['builder']);
      expectOwnerHeard(subject, none());
    },
  );
});
