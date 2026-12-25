import { describe, it } from 'bun:test';
import should from 'should';
import type { WardenFleetSession } from '../../daemon/lib/index.ts';
import { at, enabled, harness, session } from './sweep-harness.ts';

/**
 * A second look on a ferret, end to end through the real sweep: another login first, the ferret's own login only as the LAST choice
 * (a dead or full one is already left out as ineligible), so the owner's button and a ferret nobody leads are never left waiting.
 */

const lead = (id: string): WardenFleetSession => session({ id, mode: 'auto' });

const suspect = (id: string, parent?: string): WardenFleetSession => {
  const base = session({ id, status: 'awaiting_user', state: { lastActivityAt: at(-600) } });
  return { ...base, config: { ...base.config, agent: 'claude-auto-a', ...(parent === undefined ? {} : { parent }) } };
};

describe("a second look: another login first, the ferret's own login the last choice", () => {
  it('should look on the own login of a led ferret when it is the only one, and say so in the journal', async () => {
    const subject = harness({
      config: enabled({ accounts: [{ agent: 'claude-auto-a' }] }),
      fleet: [lead('lead-1'), suspect('t1', 'lead-1')],
      installed: async () => ['claude-auto-a'],
    });

    await subject.service.run({ force: false });

    should(subject.spawns.map(spawn => spawn.agent)).eql(['claude-auto-a']);
    should(subject.journal.filter(entry => entry.type === 'fleet.warden_rotation_relaxed')).have.length(1);
  });

  it('should look on the own login for a flagged ferret nobody leads, with the one login the Warden has', async () => {
    const subject = harness({
      config: enabled({ accounts: [{ agent: 'claude-auto-a' }] }),
      fleet: [suspect('t1')],
      installed: async () => ['claude-auto-a'],
    });

    await subject.service.run({ force: false });

    should(subject.spawns).have.length(1);
  });

  it("should start the look the owner asked for when only the ferret's own login is there", async () => {
    const subject = harness({
      config: enabled({ accounts: [{ agent: 'claude-auto-a' }] }),
      fleet: [suspect('t1')],
      installed: async () => ['claude-auto-a'],
    });

    await subject.service.requestInvestigation('t1');
    await subject.service.run({ force: false });

    should(subject.spawns.map(spawn => spawn.agent)).eql(['claude-auto-a']);
  });

  it("should look on ANOTHER login when one is there, never on the ferret's own", async () => {
    const subject = harness({
      config: enabled({ accounts: [{ agent: 'claude-auto-a' }, { agent: 'claude-default' }] }),
      fleet: [suspect('t1')],
      installed: async () => ['claude-auto-a', 'claude-default'],
    });

    await subject.service.run({ force: false });

    should(subject.spawns.map(spawn => spawn.agent)).eql(['claude-default']);
  });

  it('should treat two runtimes on ONE sign-in as one login: the look goes to the other sign-in', async () => {
    const signIn: Record<string, string> = {
      'claude-auto-a': 'sign-in-1',
      'claude-opus': 'sign-in-1',
      'claude-default': 'sign-in-2',
    };
    const subject = harness({
      config: enabled({
        accounts: [{ agent: 'claude-opus' }, { agent: 'claude-auto-a' }, { agent: 'claude-default' }],
      }),
      fleet: [suspect('t1')],
      installed: async () => ['claude-auto-a', 'claude-opus', 'claude-default'],
      loginOf: async runtime => signIn[runtime],
    });

    await subject.service.run({ force: false });

    should(subject.spawns.map(spawn => spawn.agent)).eql(['claude-default']);
  });
});
