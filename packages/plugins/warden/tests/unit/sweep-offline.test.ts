import { describe, it } from 'bun:test';
import should from 'should';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import type {
  WardenAutoMoveService,
  WardenFleetSession,
  WardenReviveService,
  WardenRuntimeState,
} from '../../daemon/lib/index.ts';
import { at, enabled, harness, session } from './sweep-harness.ts';

/** While the internet is down, the sweep's passes that could act skip: nothing is revived, moved, proposed or settled. */

const verdictsOnly = (): WardenConfig => enabled({ autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: false } });

const stuck = (): WardenFleetSession => {
  const view = session({ id: 's1', status: 'rate_limited' });
  return { ...view, config: { ...view.config, agent: 'claude-a-wrapper', harness: 'claude', model: 'exact-model' } };
};

const finishedInvestigation = (): Partial<WardenRuntimeState> => ({
  assignments: {
    s1: { wardenId: 'w0', spawnedAt: at(-30), capability: 'c', kinds: ['unattended_question'], reportPath: '/r.md' },
  },
  investigations: [
    {
      id: 'w0',
      scope: 'session',
      origin: 'jev',
      targetId: 's1',
      anomalyKind: 'unattended_question',
      startedAt: at(-30),
      reportPath: '/r.md',
    },
  ],
});

const reports = {
  '/r.md':
    'Verdict: NUDGE\n\n# Warden report — s1 (teammate :s1, -)\n\n- **Anomaly kind:** unattended_question\n\n## Summary\n- **Recommended action:** MOVE (claude-b-wrapper) — quota is out\n- **Outcome:** done\n',
};

function services() {
  const calls = { revive: 0, move: 0, failover: 0 };
  const revive = {
    run: async (input: { revive?: unknown }) => {
      calls.revive += 1;
      return { revive: input.revive, actions: [], revived: new Set<string>() };
    },
  } as unknown as WardenReviveService;
  const autoMove = {
    run: async () => {
      calls.move += 1;
      return { actions: [], moved: new Set<string>(), resumed: new Set<string>() };
    },
    failover: async () => {
      calls.failover += 1;
      return { agent: 'claude-b-wrapper' };
    },
    moveCandidates: async () => [],
    settled: async () => undefined,
  } as unknown as WardenAutoMoveService;
  return { calls, revive, autoMove };
}

describe('the sweep while the internet is down', () => {
  it('should skip the revive pass and the move pass, and run both once the network is back', async () => {
    const { calls, revive, autoMove } = services();
    let down = true;
    const subject = harness({
      config: verdictsOnly(),
      fleet: [stuck()],
      unobservedRevive: revive,
      unobservedAutoMove: autoMove,
      offline: async () => down,
    });
    await subject.service.run({ force: false });
    should(calls).eql({ revive: 0, move: 0, failover: 0 });
    down = false;
    await subject.service.run({ force: false });
    should(calls.revive).equal(1);
    should(calls.move).equal(1);
  });

  it('should leave a finished investigation unsettled, with no failover proposed, until the network is back', async () => {
    const { calls, revive, autoMove } = services();
    let down = true;
    const subject = harness({
      config: verdictsOnly(),
      fleet: [stuck()],
      reports,
      state: finishedInvestigation(),
      unobservedRevive: revive,
      unobservedAutoMove: autoMove,
      offline: async () => down,
    });
    await subject.service.run({ force: false });
    should(calls.failover).equal(0);
    should(Object.keys(subject.state().assignments ?? {})).eql(['s1']);
    should(subject.state().actions ?? []).eql([]);
    down = false;
    await subject.service.run({ force: false });
    should(calls.failover).equal(1);
    should(Object.keys(subject.state().assignments ?? {})).eql([]);
  });

  it('should run as before when the gate cannot answer, or is not there', async () => {
    const { calls, revive, autoMove } = services();
    const broken = harness({
      config: verdictsOnly(),
      fleet: [stuck()],
      unobservedRevive: revive,
      unobservedAutoMove: autoMove,
      offline: async () => Promise.reject(new Error('unreadable')),
    });
    await broken.service.run({ force: false });
    should(calls.revive).equal(1);
    should(calls.move).equal(1);
    const bare = services();
    await harness({
      config: verdictsOnly(),
      fleet: [stuck()],
      unobservedRevive: bare.revive,
      unobservedAutoMove: bare.autoMove,
    }).service.run({ force: false });
    should(bare.calls.revive).equal(1);
  });
});
