import { expect, test } from 'bun:test';
import { at, enabled, harness, JEV_INVESTIGATE, session, unattended, withGuardedRestart } from './sweep-harness.ts';
import type { WardenRuntimeState } from '../../daemon/lib/state.ts';
const report =
  'Verdict: RESUME\n\n# Warden report — s1\n\n- **Anomaly kind:** unattended_question\n\n## Summary\n- **Recommended action:** RESTART — frozen\n- **Outcome:** done\n';
const finished = (launch: string | undefined = 'L1'): WardenRuntimeState => ({
  assignments: {
    s1: {
      wardenId: 'w0',
      spawnedAt: at(-30),
      capability: 'c',
      kinds: ['unattended_question'],
      reportPath: '/r.md',
      ...(launch === undefined ? {} : { targetLaunch: launch }),
    },
  },
});
function reviewed(launch: string | undefined = 'L1', fails = false) {
  const s = harness({
    config: enabled(),
    fleet: [session({ id: 's1', status: 'running' })],
    reports: { '/r.md': report },
    state: finished(launch),
    ...(fails ? { remedyFails: 'restart' } : {}),
  });
  withGuardedRestart(s);
  return s;
}
test.each(['missing', 'moved', 'budget', 'door'] as const)(
  'an investigation cannot restart with %s proof; its successful control uses the shared budget',
  async refusal => {
    const good = reviewed();
    await good.service.run({ force: false });
    expect(good.remedies.map(r => r.action)).toEqual(['restart']);
    expect(good.state().ladderRestarts?.s1).toHaveLength(1);
    const s = reviewed(refusal === 'moved' ? 'L0' : undefined);
    if (refusal === 'missing') {
      const { targetLaunch: _old, ...old } = finished().assignments!.s1!;
      s.setState({ assignments: { s1: old } });
    }
    if (refusal !== 'missing' && refusal !== 'moved') s.setState(finished());
    if (refusal === 'budget') s.setState({ ...finished(), ladderRestarts: { s1: [at(-1), at(-1), at(-1)] } });
    if (refusal === 'door') delete s.ports.remedies.restartIf;
    await s.service.run({ force: false });
    expect(s.remedies).toEqual([]);
    expect(s.state().actions?.some(a => a.action === 'restart' && a.outcome === 'done')).toBe(false);
  },
);
test('an unclear investigation restart is recorded as failed and spends the same rolling budget without another act', async () => {
  const s = reviewed('L1', true);
  await s.service.run({ force: false });
  expect(s.state().ladderRestarts?.s1).toHaveLength(1);
  expect(s.state().interrupted?.s1?.leadOwed).toBe('restart-unknown');
  expect(s.state().actions?.[0]).toMatchObject({ action: 'restart', outcome: 'failed' });
});
test('a host with no shared ladder cannot fall back to the bare restart remedy', async () => {
  const s = harness({
    config: enabled(),
    fleet: [session({ id: 's1', status: 'running' })],
    reports: { '/r.md': report },
    state: finished(),
  });
  await s.service.run({ force: false });
  expect(s.remedies).toEqual([]);
  expect(s.state().actions?.[0]).toMatchObject({ action: 'restart', outcome: 'held' });
});
test.each(['gone', 'finished'] as const)(
  'the investigation launch is captured before fresh facts; a target %s at that read is never investigated',
  async transition => {
    const good = harness({ config: enabled(), fleet: [unattended('s1')] });
    withGuardedRestart(good);
    await good.service.run({ force: false });
    expect(good.spawns).toHaveLength(1);
    expect(good.state().assignments?.s1?.targetLaunch).toBe('L1');
    const s = harness({ config: enabled(), fleet: [unattended('s1')] });
    withGuardedRestart(s);
    s.ports.remedies.handle = async () => {
      s.setFleet(transition === 'gone' ? [] : [session({ id: 's1', status: 'completed' })]);
      return 'L1';
    };
    await s.service.run({ force: false });
    expect(s.spawns).toEqual([]);
  },
);
test.each(['gone', 'finished'] as const)(
  'Jev captures a launch before its facts; a target %s during that read reaches no decision model',
  async transition => {
    const config = enabled({ layers: { jev: true, llm: true } });
    const good = harness({ config, fleet: [unattended('s1')], guard: [JEV_INVESTIGATE] });
    withGuardedRestart(good);
    await good.service.run({ force: false });
    expect(good.guarded.length).toBeGreaterThan(0);
    const s = harness({ config, fleet: [unattended('s1')], guard: [JEV_INVESTIGATE] });
    withGuardedRestart(s);
    s.ports.remedies.handle = async () => {
      s.setFleet(transition === 'gone' ? [] : [session({ id: 's1', status: 'completed' })]);
      return 'L1';
    };
    await s.service.run({ force: false });
    expect(s.guarded).toEqual([]);
    expect(s.remedies).toEqual([]);
  },
);
