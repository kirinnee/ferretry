import { expect, test } from 'bun:test';
import { WardenCallsignTakenError } from '../../daemon/lib/index.ts';
import { daemonBusy } from '../../daemon/lib/jev-memory.ts';
import { at, enabled, harness, triageable, unattended } from './sweep-harness.ts';

test('pressure leaves investigations queued even on a forced sweep; recovery starts the same request', async () => {
  let held = true;
  const subject = harness({
    config: enabled({ layers: { jev: true, llm: true } }),
    fleet: [unattended('s1')],
    investigationsHeld: () => held,
  });
  await subject.service.requestInvestigation('s1');
  await subject.service.run({ force: true });
  expect(subject.spawns).toHaveLength(0);
  expect(subject.guarded).toHaveLength(0);
  expect(subject.state().assignedQueue?.map(entry => entry.sessionId)).toContain('s1');
  held = false;
  await subject.service.run({ force: true });
  expect(subject.spawns).toHaveLength(1);
});

test('automatic triage makes no model call under pressure and recovers without an account strike', async () => {
  let held = true;
  const subject = harness({
    config: enabled({ layers: { jev: true, llm: true } }),
    fleet: [unattended('s1')],
    investigationsHeld: () => held,
  });
  await subject.service.run({ force: false });
  expect(subject.spawns).toHaveLength(0);
  expect(subject.guarded).toHaveLength(0);
  expect(subject.state().failover?.demotedUntil ?? {}).toEqual({});
  held = false;
  await subject.service.run({ force: false });
  expect(subject.guarded.length).toBeGreaterThan(0);
});

test('pressure rising during triage defers the remaining cases until recovery', async () => {
  let held = false;
  let first = true;
  const subject = harness({
    config: enabled({ layers: { jev: true, llm: true } }),
    fleet: [unattended('s1'), unattended('s2')],
    investigationsHeld: () => held,
    evidence: async () => {
      if (first) {
        first = false;
        held = true;
      }
      return { recentTurns: [] };
    },
  });
  await subject.service.run({ force: false });
  expect(subject.guarded).toHaveLength(1);
  expect(subject.spawns).toHaveLength(0);
  held = false;
  await subject.service.run({ force: false });
  expect(subject.guarded).toHaveLength(2);
});

test('fleet triage interrupted by pressure does not report the unasked flags as settled', async () => {
  let held = false;
  const subject = harness({
    config: enabled({ layers: { jev: true, llm: true } }),
    fleet: [triageable('s1'), triageable('s2')],
    investigationsHeld: () => held,
    evidence: async () => {
      held = true;
      return { recentTurns: [] };
    },
  });
  const view = await subject.service.run({ force: false });
  expect(subject.guarded).toHaveLength(1);
  expect(subject.spawns).toHaveLength(0);
  expect(view.message).toBe('machine pressure holds investigations');
});

test('pressure arising during a name collision holds the retry and the remaining batch without penalties', async () => {
  let held = false;
  const subject = harness({
    config: enabled({ maxAssignedWardens: 2 }),
    fleet: [unattended('s1'), unattended('s2'), unattended('s3'), unattended('s4')],
    investigationsHeld: () => held,
    spawn: async (request, call) => {
      if (call === 0) {
        held = true;
        throw new WardenCallsignTakenError(request.teammate ?? '');
      }
      return {
        sessionId: `w${call}`,
        createdAt: at(0),
        agent: request.agent,
        harness: 'claude',
        model: 'test',
        modelSource: 'configured',
      };
    },
  });
  await subject.service.requestInvestigation('s1');
  await subject.service.requestInvestigation('s2');
  await subject.service.requestInvestigation('s3');
  await subject.service.requestInvestigation('s4');
  await subject.service.run({ force: true });
  expect(subject.spawns).toHaveLength(1);
  expect(subject.state().assignedQueue?.map(entry => entry.sessionId)).toEqual(['s1', 's2', 's3', 's4']);
  expect(subject.state().assignedCooldowns ?? {}).toEqual({});
  expect(subject.state().failover?.demotedUntil ?? {}).toEqual({});
  held = false;
  await subject.service.run({ force: true });
  expect(subject.spawns).toHaveLength(3);
  expect(Object.keys(subject.state().assignments ?? {})).toEqual(['s1', 's2']);
  expect(subject.state().assignedQueue?.map(entry => entry.sessionId)).toEqual(['s3', 's4']);
});

test('a busy machine (load) still gets the one small question to Jev; no investigator is started', async () => {
  const subject = harness({
    config: enabled({ layers: { jev: true, llm: true } }),
    fleet: [unattended('s1')],
    investigationsHeld: () => true,
    jevHeld: () => false,
  });
  await subject.service.run({ force: false });
  expect(subject.guarded.length).toBeGreaterThan(0);
  expect(subject.spawns).toHaveLength(0);
});

test('a forced investigation under load still starts nothing, and asks Jev nothing it was not asked to', async () => {
  const subject = harness({
    config: enabled({ layers: { jev: true, llm: true } }),
    fleet: [unattended('s1')],
    investigationsHeld: () => true,
    jevHeld: () => false,
  });
  await subject.service.requestInvestigation('s1');
  await subject.service.run({ force: true });
  expect(subject.spawns).toHaveLength(0);
  expect(subject.guarded).toHaveLength(0);
});

test('a late or out-of-memory daemon asks Jev nothing: one record and one log line per flag, nothing saved up, asked anew when it clears', async () => {
  let held = true;
  const subject = harness({
    config: enabled({ layers: { jev: true, llm: true } }),
    fleet: [unattended('s1')],
    investigationsHeld: () => held,
    jevHeld: () => held,
  });
  await subject.service.run({ force: false });
  await subject.service.run({ force: false });
  expect(subject.guarded).toHaveLength(0);
  expect(subject.spawns).toHaveLength(0);
  const records = Object.values(subject.state().jevBefore ?? {});
  expect(records).toHaveLength(1);
  expect(records[0]).toMatchObject({ verdict: 'not_asked', why: 'busy' });
  expect(subject.journal.filter(entry => entry.type === 'fleet.warden_jev_held')).toHaveLength(1);
  expect(subject.state().passedOn ?? []).toEqual([]);
  held = false;
  await subject.service.run({ force: false });
  expect(subject.guarded.length).toBeGreaterThan(0);
});

test('only the daemon being late or out of memory holds the question: load, a stall or the disk do not, even when they win the reason', () => {
  const held = (reason: string) => ({ shedOptional: true, reason });
  expect(daemonBusy(undefined, undefined)).toBe(false);
  expect(daemonBusy({ shedOptional: false, reason: 'healthy' }, { delayed: true })).toBe(false);
  expect(daemonBusy(held('load'), { load: 3 } as never)).toBe(false);
  expect(daemonBusy(held('disk'), undefined)).toBe(false);
  expect(daemonBusy(held('memory'), undefined)).toBe(false);
  expect(daemonBusy(held('daemon-memory'), undefined)).toBe(true);
  expect(daemonBusy(held('delay'), undefined)).toBe(true);
  // A busy machine whose loop is ALSO late: the reason says load, the strain says late.
  expect(daemonBusy(held('load'), { delayed: true })).toBe(true);
  expect(daemonBusy(held('load'), { daemonMemoryBytes: 1 })).toBe(true);
});
