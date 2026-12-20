import { expect, test } from 'bun:test';
import { WardenCallsignTakenError } from '../../daemon/lib/index.ts';
import { at, enabled, harness, unattended } from './sweep-harness.ts';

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

test('pressure arising during a name collision holds the retry and the remaining batch without penalties', async () => {
  let held = false;
  const subject = harness({
    config: enabled({ maxAssignedWardens: 3 }),
    fleet: [unattended('s1'), unattended('s2')],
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
  await subject.service.run({ force: true });
  expect(subject.spawns).toHaveLength(1);
  expect(subject.state().assignedQueue?.map(entry => entry.sessionId)).toEqual(['s1', 's2']);
  expect(subject.state().assignedCooldowns ?? {}).toEqual({});
  expect(subject.state().failover?.demotedUntil ?? {}).toEqual({});
  held = false;
  await subject.service.run({ force: true });
  expect(subject.spawns).toHaveLength(3);
});
