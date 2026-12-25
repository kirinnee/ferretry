import { describe, it } from 'bun:test';
import should from 'should';
import type { WardenFleetSession } from '../../daemon/lib/index.ts';
import { at, enabled, harness, journalTypes, session } from './sweep-harness.ts';

/**
 * A second look on a ferret, end to end through the real sweep: never on the ferret's own login. When that login is the only one
 * that could look, nothing is started and its lead is told that nobody else could.
 */

const lead = (id: string): WardenFleetSession => session({ id, mode: 'auto' });

const suspect = (id: string, parent?: string): WardenFleetSession => {
  const base = session({ id, status: 'awaiting_user', state: { lastActivityAt: at(-600) } });
  return { ...base, config: { ...base.config, agent: 'claude-auto-a', ...(parent === undefined ? {} : { parent }) } };
};

describe('a second look never runs on the ferret\'s own login', () => {
  it('should start no look and tell the lead when the ferret\'s own login is the only one that could look', async () => {
    const subject = harness({
      config: enabled({ accounts: [{ agent: 'claude-auto-a' }] }),
      fleet: [lead('lead-1'), suspect('t1', 'lead-1')],
      installed: async () => ['claude-auto-a'],
    });

    await subject.service.run({ force: false });

    should(subject.spawns).have.length(0);
    const told = subject.remedies.filter(each => each.action === 'nudge' && each.sessionId === 'lead-1');
    should(told).have.length(1);
    should(told[0]?.detail).match(/nobody else could look at it/u);
    should(journalTypes(subject)).not.containEql('fleet.warden_exhausted');
  });

  it('should tell the lead once, not at every sweep, while the situation stands', async () => {
    const subject = harness({
      config: enabled({ accounts: [{ agent: 'claude-auto-a' }] }),
      fleet: [lead('lead-1'), suspect('t1', 'lead-1')],
      installed: async () => ['claude-auto-a'],
    });

    await subject.service.run({ force: false });
    await subject.service.run({ force: false });

    should(subject.remedies.filter(each => each.sessionId === 'lead-1')).have.length(1);
  });

  it('should look on ANOTHER login when one is there, never on the ferret\'s own', async () => {
    const subject = harness({
      config: enabled({ accounts: [{ agent: 'claude-auto-a' }, { agent: 'claude-default' }] }),
      fleet: [suspect('t1')],
      installed: async () => ['claude-auto-a', 'claude-default'],
    });

    await subject.service.run({ force: false });

    should(subject.spawns.map(spawn => spawn.agent)).eql(['claude-default']);
  });
});
