import { describe, it } from 'bun:test';
import should from 'should';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import type {
  WardenAutoMoveService,
  WardenFleetSession,
  WardenReviveService,
  WardenRuntimeState,
} from '../../daemon/lib/index.ts';
import { type ExchangeSend, WardenCallsignTakenError, type WardenExchangeReader } from '../../daemon/lib/index.ts';
import { at, enabled, harness, NOW, session, triageable, unattended } from './sweep-harness.ts';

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
    // Offline the sweep only lets the service write its one waiting row; the stub has none to write.
    holdOffline: async () => undefined,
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
    relocate: async () => {
      calls.move += 1;
      return { away: true };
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

describe('the sweep while both hosts are refused: nothing that spends or types', () => {
  it('should launch no investigator and run no Jev remedy, change no state, and do both once the network is back', async () => {
    let down = true;
    const subject = harness({
      config: enabled({ layers: { jev: true, llm: true } }),
      fleet: [unattended('s1')],
      offline: async () => down,
    });
    await subject.service.run({ force: true });
    should(subject.spawns).have.length(0);
    should(subject.guarded).have.length(0);
    should(subject.state().assignedQueue ?? []).eql([]);
    down = false;
    await subject.service.run({ force: true });
    should(subject.spawns.length + subject.guarded.length).be.greaterThan(0);
  });

  it('should send no report-overdue nudge and remember none, then send it once the network is back', async () => {
    const MINUTE = 60_000;
    const iso = (ms: number): string => new Date(ms).toISOString();
    const lead = session({ id: 'lead', state: { turnState: 'working' } });
    const base = session({
      id: 'reviewer',
      state: { turnState: 'your-turn', turnStateAt: iso(NOW - 30 * MINUTE) },
    });
    const reviewer: WardenFleetSession = { ...base, config: { ...base.config, parent: 'lead', teammate: 'rebecca' } };
    const asked: ExchangeSend = { from: 'lead', acceptedAt: iso(NOW - 31 * MINUTE), fate: 'delivered', turn: 4 };
    const earlier: ExchangeSend = { from: 'reviewer', acceptedAt: iso(NOW - 99 * MINUTE), fate: 'delivered' };
    const exchanges: WardenExchangeReader = {
      sends: async sessionId => (sessionId === 'reviewer' ? [asked] : sessionId === 'lead' ? [earlier] : []),
    };
    let down = true;
    const subject = harness({
      config: enabled(),
      fleet: [lead, reviewer],
      exchanges,
      offline: async () => down,
    });
    await subject.service.run({ force: false });
    should(subject.remedies).eql([]);
    should(subject.state().overdue).be.undefined();
    down = false;
    await subject.service.run({ force: false });
    should(subject.remedies.map(remedy => [remedy.action, remedy.sessionId])).eql([['nudge', 'reviewer']]);
  });

  it('should move nothing for a login that hit its budget while the network is down', async () => {
    const { calls, revive, autoMove } = services();
    const subject = harness({
      config: verdictsOnly(),
      fleet: [stuck()],
      unobservedRevive: revive,
      unobservedAutoMove: autoMove,
      offline: async () => true,
    });
    should(await subject.service.relocate('s1', 'login_ended')).be.false();
    should(calls.move).equal(0);
  });
});

describe('the sweep asks the network again right before EACH act', () => {
  it('should not start the fleet triage while both hosts are refused, and start it once the network is back', async () => {
    let down = true;
    const subject = harness({ config: enabled(), fleet: [triageable('s1')], offline: async () => down });
    await subject.service.run({ force: false });
    should(subject.spawns).have.length(0);
    should(subject.state().lastSpawnAt).be.undefined();
    down = false;
    await subject.service.run({ force: false });
    should(subject.spawns.map(request => request.name)).eql(['Fleet triage']);
  });

  it('should not start, or charge, the second investigator when the network was cut during the first start', async () => {
    let down = false;
    const subject = harness({
      config: enabled({ layers: { jev: false, llm: true }, maxAssignedWardens: 2 }),
      fleet: [unattended('s1'), unattended('s2')],
      offline: async () => down,
      spawn: async (request, call) => {
        // The first start takes 31 s (past the 30 s a verdict stays fresh) and the network goes while it runs.
        if (call === 0) down = true;
        return {
          sessionId: `w${call}`,
          createdAt: at(0),
          agent: request.agent,
          harness: 'claude' as const,
          model: request.model ?? 'glm-5.2',
          modelSource: 'configured' as const,
        };
      },
    });
    await subject.service.run({ force: false });
    should(Object.keys(subject.state().assignments ?? {})).have.length(1);
    should(subject.state().assignedQueue?.map(anomaly => anomaly.sessionId) ?? []).have.length(1);
    should(subject.spawns).have.length(1);
  });
});

describe('the outward-act chokepoints refuse while the internet is down, whatever called them', () => {
  const two = { accounts: [{ agent: 'claude-a' }, { agent: 'claude-b' }] };
  const installed = async (): Promise<readonly string[]> => ['claude-a', 'claude-b'];
  const started = (request: { readonly agent: string; readonly model?: string }, call: number) => ({
    sessionId: `w${call}`,
    createdAt: at(0),
    agent: request.agent,
    harness: 'claude' as const,
    model: request.model ?? 'm',
    modelSource: 'configured' as const,
  });

  /** The first launch fails 31 s into an outage (the verdict cache is old by then): `cut()` is the network going. */
  const failing = (cut: () => void) => async (request: { readonly agent: string }, call: number) => {
    if (call !== 0) return started(request, call);
    cut();
    throw new Error(`launch of ${request.agent} failed`);
  };

  it('START: should refuse a fleet-triage start, and a Jev call, while offline from the very first look', async () => {
    const subject = harness({
      config: enabled({ layers: { jev: true, llm: true } }),
      fleet: [triageable('s1')],
      offline: async () => true,
    });
    await subject.service.run({ force: false });
    should(subject.spawns).have.length(0);
    should(subject.guarded).have.length(0);
    should(subject.state().lastSpawnAt).be.undefined();
    should(subject.state().investigations ?? []).eql([]);
    should(subject.state().guard).be.undefined();
    should(subject.state().backoff ?? {}).eql({});
  });

  it('JEV: should not call the provider, or record a failure, when the network goes between the pass and the call', async () => {
    let down = false;
    const subject = harness({
      config: enabled({ layers: { jev: true, llm: true } }),
      fleet: [triageable('s1')],
      // Evidence is read just before the provider call: the network goes while it is gathered.
      evidence: async () => {
        down = true;
        return { recentTurns: ['turn one'], paneTail: 'screen' };
      },
      offline: async () => down,
    });
    await subject.service.run({ force: false });
    should(subject.guarded).have.length(0);
    should(subject.state().guard).be.undefined();
    should(subject.state().triageDay?.jevDecisions ?? 0).equal(0);
  });

  it('FALLBACK START: should not start, charge or strike the next login after a launch failed in an outage (assigned)', async () => {
    let down = false;
    const subject = harness({
      config: enabled(two),
      fleet: [unattended('s1')],
      installed,
      offline: async () => down,
      spawn: failing(() => {
        down = true;
      }),
    });
    await subject.service.run({ force: false });
    should(subject.spawns.map(spawn => spawn.agent)).eql(['claude-a']);
    should(subject.state().assignments ?? {}).eql({});
    should(subject.state().investigations ?? []).eql([]);
    should(subject.state().failover?.strikes ?? {}).eql({});
    should(subject.state().assignedCooldowns ?? {}).eql({});
  });

  it('FALLBACK START: should not start, charge or strike the next login after a launch failed in an outage (fleet triage)', async () => {
    let down = false;
    const subject = harness({
      config: enabled(two),
      fleet: [triageable('s1')],
      installed,
      offline: async () => down,
      spawn: failing(() => {
        down = true;
      }),
    });
    await subject.service.run({ force: false });
    should(subject.spawns.map(spawn => spawn.agent)).eql(['claude-a']);
    should(subject.state().lastSpawnAt).be.undefined();
    should(subject.state().investigations ?? []).eql([]);
    should(subject.state().failover?.strikes ?? {}).eql({});
  });

  it('COLLISION RETRY: should not retry a taken name when the network went down meanwhile, and give the names back', async () => {
    let down = false;
    const subject = harness({
      config: enabled(),
      fleet: [unattended('s1')],
      offline: async () => down,
      spawn: async (request, call) => {
        if (call === 0) {
          down = true;
          throw new WardenCallsignTakenError(request.teammate ?? '');
        }
        return started(request, call);
      },
    });
    await subject.service.run({ force: false });
    should(subject.spawns).have.length(1);
    should(subject.state().assignments ?? {}).eql({});
    should(subject.state().investigatorSequence).be.undefined();
    should(subject.state().failover?.strikes ?? {}).eql({});
  });

  it('should still start every one of them once the network is back', async () => {
    const subject = harness({ config: enabled(two), fleet: [unattended('s1')], installed, offline: async () => false });
    await subject.service.run({ force: false });
    should(subject.spawns).have.length(1);
  });
});

describe('a verdict act the internet refuses leaves the investigation open, and the gate is the last step before the act', () => {
  const killReport = {
    '/r.md':
      'Verdict: KILL\n\n# Warden report — s1 (teammate :s1, -)\n\n- **Anomaly kind:** unattended_question\n\n## Summary\n- **Outcome:** done\n',
  };
  const moveReport = {
    '/r.md':
      'Verdict: NUDGE\n\n# Warden report — s1 (teammate :s1, -)\n\n- **Anomaly kind:** unattended_question\n\n## Summary\n- **Recommended action:** MOVE (claude-b-wrapper) — quota is out\n- **Outcome:** done\n',
  };
  const stopAllowed = (): WardenConfig => {
    const config = enabled();
    return { ...config, mayActAlone: { ...config.mayActAlone, stop: true } };
  };

  it('STOP: should not stop a ferret when both hosts were found refused during the fleet read', async () => {
    let down = false;
    let seen = false;
    let reported = false;
    const subject = harness({
      config: stopAllowed(),
      fleet: [session({ id: 's1', status: 'running' })],
      // The report is read first; the fleet read that follows it (inside the act) is the one the link goes during.
      reports: {
        get '/r.md'(): string {
          reported = true;
          return killReport['/r.md'];
        },
      },
      state: finishedInvestigation(),
      offline: async () => down,
      onFleetRead: () => {
        if (reported && !seen) down = true;
        if (reported) seen = true;
      },
    });
    await subject.service.run({ force: false });
    should(subject.remedies.filter(remedy => remedy.action === 'stop')).eql([]);
    should(Object.keys(subject.state().assignments ?? {})).eql(['s1']);
    down = false;
    await subject.service.run({ force: false });
    should(subject.remedies.map(remedy => remedy.action)).eql(['stop']);
  });

  it('STOP: should not stop when the shared verdict turned while the answer was on its way (the synchronous recheck)', async () => {
    let known = false;
    const subject = harness({
      config: stopAllowed(),
      fleet: [session({ id: 's1', status: 'running' })],
      reports: killReport,
      state: finishedInvestigation(),
      offline: async () => {
        known = true;
        return false;
      },
      offlineKnown: () => known,
    });
    await subject.service.run({ force: false });
    should(subject.remedies).eql([]);
    should(Object.keys(subject.state().assignments ?? {})).eql(['s1']);
  });

  it('MOVE: should keep the investigation open (not finished, no cooldown, assignment kept) when the link went during the report read', async () => {
    let down = false;
    const { calls, revive, autoMove } = services();
    let read = false;
    const reportsThen = {
      get '/r.md'(): string {
        if (!read) down = true;
        read = true;
        return moveReport['/r.md'];
      },
    };
    const subject = harness({
      config: verdictsOnly(),
      fleet: [stuck()],
      reports: reportsThen,
      state: finishedInvestigation(),
      unobservedRevive: revive,
      unobservedAutoMove: autoMove,
      offline: async () => down,
    });
    await subject.service.run({ force: false });
    should(calls.failover).equal(0);
    should(Object.keys(subject.state().assignments ?? {})).eql(['s1']);
    should(subject.state().assignedCooldowns ?? {}).eql({});
    should(subject.state().investigations?.[0]?.finishedAt).be.undefined();
    should(subject.state().backoff ?? {}).eql({});
    down = false;
    await subject.service.run({ force: false });
    should(calls.failover).equal(1);
    should(Object.keys(subject.state().assignments ?? {})).eql([]);
    should(subject.state().investigations?.[0]?.finishedAt).not.be.undefined();
  });

  it('LAUNCH FAILURE: should ask afresh after a launch failed one second into an outage, and start no second login', async () => {
    let down = false;
    const two = { accounts: [{ agent: 'claude-a' }, { agent: 'claude-b' }] };
    const subject = harness({
      config: enabled(two),
      fleet: [unattended('s1')],
      installed: async () => ['claude-a', 'claude-b'],
      // The cached verdict still says online (it is under 30 s old); only a fresh test knows.
      offline: async fresh => (fresh === true ? down : false),
      spawn: async (request, call) => {
        if (call === 0) {
          down = true;
          throw new Error(`launch of ${request.agent} failed`);
        }
        return {
          sessionId: `w${call}`,
          createdAt: at(0),
          agent: request.agent,
          harness: 'claude' as const,
          model: request.model ?? 'm',
          modelSource: 'configured' as const,
        };
      },
    });
    await subject.service.run({ force: false });
    should(subject.spawns.map(spawn => spawn.agent)).eql(['claude-a']);
    should(subject.state().investigations ?? []).eql([]);
    should(subject.state().failover?.strikes ?? {}).eql({});
  });

  it('LAUNCH FAILURE: should still strike the login when a fresh test finds the network up', async () => {
    const two = { accounts: [{ agent: 'claude-a' }, { agent: 'claude-b' }] };
    const subject = harness({
      config: enabled(two),
      fleet: [unattended('s1')],
      installed: async () => ['claude-a', 'claude-b'],
      offline: async () => false,
      spawn: async (request, call) => {
        if (call === 0) throw new Error('launch failed');
        return {
          sessionId: `w${call}`,
          createdAt: at(0),
          agent: request.agent,
          harness: 'claude' as const,
          model: request.model ?? 'm',
          modelSource: 'configured' as const,
        };
      },
    });
    await subject.service.run({ force: false });
    should(subject.spawns.map(spawn => spawn.agent)).eql(['claude-a', 'claude-b']);
  });
});
