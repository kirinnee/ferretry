import { recordWardenAction } from '../../daemon/lib/record-action.ts';
import type { AutoMoveMemory, AutoMoveSubject } from '../../daemon/lib/auto-move.ts';
import { describe, it } from 'bun:test';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import should from 'should';
import { WardenAutoMoveService, type WardenFleetSession } from '../../daemon/lib/index.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';
import type { WardenRuntimeState } from '../../daemon/lib/index.ts';
import type { MoveProposal } from '../../daemon/lib/move-proposal.ts';
import { at, enabled, harness, NOW, session } from './sweep-harness.ts';

const moving = (changes: Partial<WardenConfig['autoMove']> = {}): WardenConfig =>
  enabled({
    autoMove: {
      ...DEFAULT_WARDEN_CONFIG.autoMove,
      // The dormant relocate path is still proved: it needs the trigger a default no longer offers.
      when: ['rate_limited', 'budget_exceeded', 'login_ended'],
      enabled: true,
      ...changes,
    },
  });

/** Moving by rule switched off (it is ON by default), so a test about a VERDICT's move sees only the verdict's. */
const verdictsOnly = (): WardenConfig => moving({ enabled: false });

/** A ferret sitting on a usage limit that has not reset: nothing the detector flags yet. */
const limited = (id = 's1'): WardenFleetSession => {
  const view = session({ id, status: 'rate_limited', state: { quota: { resetAt: Date.parse('2099-01-01') } } });
  return { ...view, config: { ...view.config, agent: 'claude-a-wrapper', harness: 'claude', model: 'exact-model' } };
};

const spent = { usage: { fiveHour: { usedPercent: 100 }, weekly: {} } };

function mover(
  moved: { sessionId: string; agent: string }[],
  fleet: Parameters<typeof facts>[0] = {
    runtimes: [runtime('claude-a'), runtime('claude-b')],
    credentials: [credential('claude-a-login'), credential('claude-b-login')],
    tools: [tool('claude', true)],
  },
  guard: {
    readonly hold?: () => Promise<string | undefined> | string | undefined;
    readonly facts?: () => void;
    readonly ledger?: { value: unknown };
    readonly resumed?: string[];
    /** Every approval the Warden asks the owner for. */
    readonly proposed?: MoveProposal[];
  } = {},
) {
  const stored = guard.ledger ?? { value: undefined };
  const approvals: MoveProposal[] = [];
  return new WardenAutoMoveService({
    approvals: async (id, from) => {
      const proposal = approvals.find(proposal => proposal.sessionId === id && proposal.from === from);
      return {
        open: proposal === undefined ? 0 : 1,
        rejected: false,
        ...(proposal === undefined
          ? {}
          : { approval: { askId: 'A1', at: new Date(NOW).toISOString(), from, trigger: proposal.trigger } }),
      };
    },
    facts: async () => {
      guard.facts?.();
      return facts(fleet);
    },
    ownerHold: async () => await guard.hold?.(),
    blockingJobs: async () => [],
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async (sessionId, request) => {
      moved.push({ sessionId, agent: request.agent });
    },
    propose: async proposal => {
      approvals.push(proposal);
      guard.proposed?.push(proposal);
      return 'raised';
    },
    resume: async sessionId => {
      guard.resumed?.push(sessionId);
    },
    launchOf: async () => ({ model: 'exact-model' }),
    agentOf: async sessionId => moved.find(entry => entry.sessionId === sessionId)?.agent ?? 'claude-a-wrapper',
    ledger: {
      read: async () => stored.value,
      write: async memory => {
        stored.value = memory;
      },
    },
    notifyOwner: async () => undefined,
    emit: async () => undefined,
    journal: { record: () => undefined },
  });
}

describe('moving a ferret that hit a limit, in the sweep', () => {
  it('should PROPOSE the move of a rate-limited ferret, list it under Recent actions as held, and move nothing', async () => {
    // Arrange
    const moved: { sessionId: string; agent: string }[] = [];
    const proposed: MoveProposal[] = [];
    const subject = harness({
      config: moving(),
      fleet: [limited()],
      unobservedAutoMove: mover(moved, undefined, { proposed }),
    });

    // Act
    await subject.service.run({ force: false });
    const status = await subject.service.status();

    // Assert
    should(moved).deepEqual([]);
    should(proposed.map(proposal => [proposal.sessionId, proposal.from, proposal.to])).deepEqual([
      ['s1', 'claude-a-wrapper', 'claude-b-wrapper'],
    ]);
    should(subject.state().actions?.[0]).match({
      action: 'failover',
      outcome: 'held',
      actor: 'auto',
      fromAgent: 'claude-a-wrapper',
    });
    should(status.actionTotals?.find(entry => entry.action === 'failover' && entry.outcome === 'done')).be.undefined();
  });

  it('should preserve a committed explanation when a later ferret fails its ledger write', async () => {
    let memory: AutoMoveMemory = { sessions: {} };
    let subject: ReturnType<typeof harness>;
    const autoMove = new WardenAutoMoveService({
      approvals: async (id, from) => ({
        open: 0,
        rejected: true,
        approval: { askId: 'A-' + id, from, trigger: 'verdict', at: at(-60), rejectedAt: at(-60), rejected: true },
      }),
      facts: async () => facts(),
      launchOf: async () => ({ model: 'exact-model' }),
      agentOf: async () => 'claude-a-wrapper',
      ownerHold: async () => undefined,
      blockingJobs: async () => [],
      stopJobs: async () => ({ stopped: [], survivors: [] }),
      move: async () => {
        throw new Error('a veto must never move');
      },
      resume: async () => {},
      propose: async () => {
        throw new Error('a veto must never re-ask');
      },
      notifyOwner: async () => {},
      emit: async () => {},
      journal: { record: () => {} },
      ledger: {
        read: async () => memory,
        write: async (next, actions = []) => {
          if (actions.some(action => action.sessionId === 's2')) throw new Error('later ledger write failed');
          memory = next;
          let stored = subject.state();
          for (const action of actions) stored = recordWardenAction(stored, action);
          subject.setState(stored);
        },
      },
    });
    subject = harness({
      config: { ...moving(), layers: { jev: false, llm: false } },
      fleet: [limited('s1'), limited('s2')],
      unobservedAutoMove: autoMove,
    });
    await subject.service.run({ force: false });
    const explanations = subject.state().actions?.filter(action => action.detail.includes('your No'));
    should(explanations).have.length(1);
    should(explanations?.[0]?.sessionId).equal('s1');
    should(memory.sessions.s1?.vetoTold).be.a.String();
    should(memory.sessions.s2?.vetoTold).be.undefined();
  });

  it('should move nothing while the setting is off', async () => {
    // Arrange
    const moved: { sessionId: string; agent: string }[] = [];
    const subject = harness({
      config: moving({ enabled: false }),
      fleet: [limited()],
      unobservedAutoMove: mover(moved),
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(moved).deepEqual([]);
    should(subject.state().actions ?? []).deepEqual([]);
  });

  it('should propose a rate-limited ferret’s move when warden.yaml says nothing about moving: it is on by default', async () => {
    // Arrange
    const proposed: MoveProposal[] = [];
    const subject = harness({
      config: enabled(),
      fleet: [limited()],
      unobservedAutoMove: mover([], undefined, { proposed }),
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(proposed.map(proposal => proposal.to)).deepEqual(['claude-b-wrapper']);
  });

  describe('a ferret with nowhere to go, once its limit has reset, with Jev and investigations off', () => {
    const reset = (id = 's1'): WardenFleetSession => {
      const view = limited(id);
      return { ...view, state: { ...view.state, quota: { resetAt: NOW - 60_000 } } };
    };
    const alone = { runtimes: [runtime('claude-a')], credentials: [credential('claude-a-login')], tools: [] };
    /** Both triage layers off: nothing but rules runs. */
    const noJev = (autoMove: Partial<WardenConfig['autoMove']> = {}): WardenConfig => ({
      ...moving(autoMove),
      layers: { jev: false, llm: false },
    });

    it('should be resumed by rule and listed as an automatic resume', async () => {
      // Arrange
      const resumed: string[] = [];
      const subject = harness({
        config: noJev(),
        fleet: [reset()],
        unobservedAutoMove: mover([], alone, { resumed }),
      });

      // Act
      await subject.service.run({ force: false });

      // Assert
      should(resumed).deepEqual(['s1']);
      should(subject.state().actions?.map(action => [action.action, action.outcome, action.actor])).containEql([
        'resume',
        'done',
        'auto',
      ]);
    });

    it('should not also be handed to an investigation as a quota reset nobody acted on', async () => {
      // Arrange: the investigation layer is on, so a flag still standing would be investigated (and cost money).
      const resumed = harness({
        config: moving(),
        fleet: [reset()],
        unobservedAutoMove: mover([], alone, { resumed: [] }),
      });
      const left = harness({
        config: moving({ enabled: false }),
        fleet: [reset()],
        unobservedAutoMove: mover([], alone),
      });

      // Act
      await resumed.service.run({ force: false });
      await left.service.run({ force: false });

      // Assert
      should(resumed.spawns).have.length(0);
      should(left.spawns).have.length(1);
    });

    it('should stay flagged for Jev when moving is switched off, and be resumed by nobody here', async () => {
      // Arrange
      const resumed: string[] = [];
      const subject = harness({
        config: noJev({ enabled: false }),
        fleet: [reset()],
        unobservedAutoMove: mover([], alone, { resumed }),
      });

      // Act
      await subject.service.run({ force: false });

      // Assert
      should(resumed).deepEqual([]);
      should((subject.state().lastAnomalies ?? []).map(anomaly => anomaly.kind)).containEql('quota_reset_passed');
    });
  });

  it('should propose moving a ferret past its hard budget when asked to, and only when budgets are a trigger', async () => {
    // Arrange
    const proposedOn: MoveProposal[] = [];
    const proposedOff: MoveProposal[] = [];
    const running = { ...limited(), state: { status: 'running' as const } };
    const on = harness({
      config: moving(),
      fleet: [running],
      unobservedAutoMove: mover([], undefined, { proposed: proposedOn }),
    });
    const off = harness({
      config: moving({ when: ['rate_limited'] }),
      fleet: [running],
      unobservedAutoMove: mover([], undefined, { proposed: proposedOff }),
    });

    // Act
    const yes = await on.service.relocate('s1', 'budget_exceeded');
    const no = await off.service.relocate('s1', 'budget_exceeded');

    // Assert: nothing left the login, so the budget stop goes on as it was going to.
    should(yes).be.false();
    should(no).be.false();
    should(proposedOn.map(proposal => [proposal.trigger, proposal.to])).deepEqual([
      ['budget_exceeded', 'claude-b-wrapper'],
    ]);
    should(proposedOff).deepEqual([]);
    should(on.state().actions?.[0]).match({ action: 'failover', outcome: 'held', actor: 'auto' });
  });

  it('should never move a warden through the budget path', async () => {
    // Arrange
    const moved: { sessionId: string; agent: string }[] = [];
    const warden = { ...limited(), config: { ...limited().config, label: 'fleet-warden' } };
    const subject = harness({ config: moving(), fleet: [warden], unobservedAutoMove: mover(moved) });

    // Act
    const result = await subject.service.relocate('s1', 'budget_exceeded');

    // Assert
    should(result).be.false();
    should(moved).deepEqual([]);
  });
});

describe('moving in the sweep when the mover fails', () => {
  const broken = (relocated?: Partial<Awaited<ReturnType<WardenAutoMoveService['relocate']>>>) =>
    ({
      run: async () => {
        throw new Error('disk full');
      },
      relocate: async () => {
        if (relocated === undefined) throw new Error('disk full');
        return { away: false, ...relocated };
      },
    }) as unknown as WardenAutoMoveService;

  it('should journal a mover that threw and still finish the sweep', async () => {
    // Arrange
    const subject = harness({ config: moving(), fleet: [limited()], unobservedAutoMove: broken() });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.journal.map(entry => entry.type)).containEql('fleet.warden_auto_move_failed');
    should(subject.state().lastSweepAt).not.be.undefined();
  });

  it('should answer not moved when the budget move threw, and write down only what the mover did', async () => {
    // Arrange
    const held = {
      at: new Date(Date.parse('2026-11-01T12:00:00.000Z')).toISOString(),
      sessionId: 's1',
      action: 'failover' as const,
      outcome: 'held' as const,
      by: 'warden' as const,
      actor: 'auto' as const,
      detail: 'Not moved.',
    };
    const thrown = harness({ config: moving(), fleet: [limited()], unobservedAutoMove: broken() });
    const quiet = harness({ config: moving(), fleet: [limited()], unobservedAutoMove: broken({}) });
    const holding = harness({ config: moving(), fleet: [limited()], unobservedAutoMove: broken({ action: held }) });

    // Act
    const threw = await thrown.service.relocate('s1', 'budget_exceeded');
    const nothing = await quiet.service.relocate('s1', 'budget_exceeded');
    const kept = await holding.service.relocate('s1', 'budget_exceeded');

    // Assert
    should(threw).be.false();
    should(thrown.journal.map(entry => entry.type)).containEql('fleet.warden_auto_move_failed');
    should(nothing).be.false();
    should(quiet.state().actions ?? []).deepEqual([]);
    should(kept).be.false();
    should(holding.state().actions?.[0]).match({ action: 'failover', outcome: 'held', detail: 'Not moved.' });
  });
});

describe('moving a ferret at work, between two sweeps', () => {
  const working = { id: 's1', agent: 'claude-a-wrapper' } as unknown as AutoMoveSubject;
  const action = {
    at: new Date(NOW).toISOString(),
    sessionId: 's1',
    action: 'failover' as const,
    outcome: 'done' as const,
    by: 'warden' as const,
    actor: 'auto' as const,
    detail: 'Moved at a break.',
  };
  const over = (result: unknown, options: { readonly offline?: boolean } = {}) => {
    const begun: number[] = [];
    const service = {
      beginWorkingRound: async (nowMs: number) => void begun.push(nowMs),
      moveWorking: async () => {
        if (result instanceof Error) throw result;
        return result;
      },
    } as unknown as WardenAutoMoveService;
    const subject = harness({
      config: moving(),
      fleet: [],
      unobservedAutoMove: service,
      offline: async () => options.offline === true,
    });
    return { subject, begun, moves: async () => await subject.service.moveWorking(working, moving()) };
  };

  it('should say whether it moved, stays, or is to be tried at its next break, and write down what was done', async () => {
    const moved = over({ moved: true, action });
    should(await moved.moves()).equal('moved');
    should(moved.subject.state().actions?.[0]).match({ outcome: 'done', detail: 'Moved at a break.' });
    const passed = over({ moved: false, breakPassed: true });
    should(await passed.moves()).equal('wait');
    should(passed.subject.state().actions ?? []).deepEqual([]);
    should(await over({ moved: false }).moves()).equal('stays');
    should(await over(undefined).moves()).equal('stays');
  });

  it('should leave it where it is while the internet is down, without a mover, and when the mover threw, which is journalled', async () => {
    should(await over({ moved: true, action }, { offline: true }).moves()).equal('stays');
    const alone = harness({ config: moving(), fleet: [] });
    should(await alone.service.moveWorking(working, moving())).equal('stays');
    await alone.service.beginWorkingRound();
    const broken = over(new Error('disk full'));
    should(await broken.moves()).equal('stays');
    should(broken.subject.journal.map(entry => entry.type)).containEql('fleet.warden_auto_move_failed');
  });

  it('should begin a round with the time of the sweep’s own clock', async () => {
    const round = over(undefined);
    await round.subject.service.beginWorkingRound();
    should(round.begun).deepEqual([NOW]);
  });
});

describe('moving in the sweep alongside a budget stop', () => {
  it('should keep the action a budget stop wrote while the sweep’s moves ran, beside the sweep’s own', async () => {
    // Arrange
    const at = new Date(NOW).toISOString();
    const action = (sessionId: string, detail: string) => ({
      at,
      sessionId,
      action: 'failover' as const,
      outcome: 'done' as const,
      by: 'warden' as const,
      actor: 'auto' as const,
      detail,
    });
    let subject: ReturnType<typeof harness> | undefined;
    const mover = {
      run: async () => {
        // The budget tick moves s2 while the sweep is busy moving s1.
        await subject?.service.relocate('s2', 'budget_exceeded');
        return { actions: [action('s1', 'Moved by the sweep.')], moved: new Set(['s1']) };
      },
      relocate: async () => ({ away: true, action: action('s2', 'Moved by the budget stop.') }),
    } as unknown as WardenAutoMoveService;
    subject = harness({ config: moving(), fleet: [limited('s1'), limited('s2')], unobservedAutoMove: mover });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should((subject.state().actions ?? []).map(entry => entry.detail).sort()).deepEqual([
      'Moved by the budget stop.',
      'Moved by the sweep.',
    ]);
  });
});

describe('a MOVE verdict, in the sweep', () => {
  const stuck = (): WardenFleetSession => {
    const view = session({ id: 's1', status: 'rate_limited' });
    return { ...view, config: { ...view.config, agent: 'claude-a-wrapper', harness: 'claude', model: 'exact-model' } };
  };
  const verdict = (): Partial<WardenRuntimeState> => ({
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
  const reports = (login: string) => ({
    '/r.md': `Verdict: NUDGE\n\n# Warden report — s1 (teammate :s1, -)\n\n- **Anomaly kind:** unattended_question\n\n## Summary\n- **Recommended action:** MOVE (${login}) — quota is out\n- **Outcome:** done\n`,
  });
  const three = {
    runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
    credentials: [
      credential('claude-a-login', spent),
      credential('claude-b-login', spent),
      credential('claude-c-login'),
    ],
    tools: [tool('claude', true)],
  };
  const run = async (login: string, fleet?: Parameters<typeof mover>[1]) => {
    const subject = harness({
      config: verdictsOnly(),
      fleet: [stuck()],
      reports: reports(login),
      state: verdict(),
      unobservedAutoMove: mover([], fleet),
    });
    await subject.service.run({ force: false });
    return subject;
  };

  it('should PROPOSE the login the verdict named when it is ready, and run no move', async () => {
    // Arrange
    const proposed: MoveProposal[] = [];
    const subject = harness({
      config: verdictsOnly(),
      fleet: [stuck()],
      reports: reports('claude-b-wrapper'),
      state: verdict(),
      unobservedAutoMove: mover([], undefined, { proposed }),
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.remedies).deepEqual([]);
    should(proposed.map(proposal => [proposal.trigger, proposal.to])).deepEqual([['verdict', 'claude-b-wrapper']]);
    should(subject.state().actions?.[0]).match({ action: 'failover', outcome: 'held', agent: 'claude-b-wrapper' });
  });

  it('should propose the best ready login instead when the named one is out of quota, and say so', async () => {
    // Arrange
    const proposed: MoveProposal[] = [];
    const subject = harness({
      config: verdictsOnly(),
      fleet: [stuck()],
      reports: reports('claude-b-wrapper'),
      state: verdict(),
      unobservedAutoMove: mover([], three, { proposed }),
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.remedies).deepEqual([]);
    should(proposed.map(proposal => proposal.to)).deepEqual(['claude-c-wrapper']);
    should(subject.state().actions?.[0]).match({ action: 'failover', outcome: 'held', agent: 'claude-c-wrapper' });
  });

  it('should refuse the move, with every reason, when no login can take the ferret', async () => {
    // Act
    const subject = await run('claude-b-wrapper', {
      ...three,
      credentials: [
        credential('claude-a-login', spent),
        credential('claude-b-login', spent),
        credential('claude-c-login', spent),
      ],
    });

    // Assert
    should(subject.remedies).deepEqual([]);
    should(subject.state().actions?.[0]).match({
      action: 'failover',
      outcome: 'failed',
      detail: /no login could take it\. Tried claude-b/,
    });
  });

  describe('and what the owner has open', () => {
    const verdictOn = (autoMove: WardenAutoMoveService) =>
      harness({
        config: verdictsOnly(),
        fleet: [stuck()],
        reports: reports('claude-b-wrapper'),
        state: verdict(),
        unobservedAutoMove: autoMove,
      });

    it('should not move a ferret the owner has something open on, and say why', async () => {
      // Arrange: an input card, a phone approval, a plan card or a copied secret — Accounts answers one yes.
      const subject = verdictOn(mover([], undefined, { hold: () => 'it has something of the owner open' }));

      // Act
      await subject.service.run({ force: false });

      // Assert
      should(subject.remedies).deepEqual([]);
      should(subject.state().actions?.[0]).match({
        action: 'failover',
        outcome: 'failed',
        detail: /not moved: it has something of the owner open/,
      });
    });

    it('should not move when the hold cannot be read, or the read throws', async () => {
      // Arrange
      const absent = verdictOn(
        mover([], undefined, {
          hold: () => "whether something of the owner's is open on it could not be checked (Accounts did not answer)",
        }),
      );
      const throwing = verdictOn(
        mover([], undefined, {
          hold: () => {
            throw new Error('accounts exploded');
          },
        }),
      );

      // Act
      await absent.service.run({ force: false });
      await throwing.service.run({ force: false });

      // Assert
      should(absent.remedies).deepEqual([]);
      should(throwing.remedies).deepEqual([]);
      should(throwing.state().actions?.[0]).match({
        outcome: 'failed',
        detail: /could not be checked \(accounts exploded\)/,
      });
    });

    it('should ask once for the same verdict move, however many sweeps repeat the verdict', async () => {
      // Arrange: one service and one ledger across two sweeps, each with its own MOVE verdict for the same ferret.
      const proposed: MoveProposal[] = [];
      const service = mover([], undefined, { ledger: { value: undefined }, proposed });
      const first = verdictOn(service);
      const second = verdictOn(service);

      // Act
      await first.service.run({ force: false });
      await second.service.run({ force: false });

      // Assert: ONE approval; the second verdict is a failed act that says the owner was already asked.
      should(proposed).have.length(1);
      should(first.remedies).deepEqual([]);
      should(second.remedies).deepEqual([]);
      should(second.state().actions?.[0]).match({
        outcome: 'failed',
        detail: /you were already asked about moving it off claude-a-wrapper/,
      });
    });
  });

  it('should refuse a ferret that records no login to move from', async () => {
    // Arrange
    const nameless = stuck();
    const subject = harness({
      config: verdictsOnly(),
      fleet: [{ ...nameless, config: { ...nameless.config, agent: undefined, harness: undefined } }],
      reports: reports('claude-b-wrapper'),
      state: verdict(),
      unobservedAutoMove: mover([]),
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.remedies).deepEqual([]);
    should(subject.state().actions?.[0]).match({ outcome: 'failed', detail: /records no login to move from/ });
  });

  it('should hand the investigation the logins each flagged ferret may move to', async () => {
    // Arrange
    const flagged = session({ id: 's1', status: 'rate_limited', state: { quota: { resetAt: NOW - 60_000 } } });
    const subject = harness({
      config: verdictsOnly(),
      fleet: [
        {
          ...flagged,
          config: { ...flagged.config, agent: 'claude-a-wrapper', harness: 'claude', model: 'exact-model' },
        },
      ],
      unobservedAutoMove: mover([], three),
    });

    // Act
    await subject.service.run({ force: false });

    // Assert
    should(subject.spawns[0]?.prompt).containEql('## Move candidates');
    should(subject.spawns[0]?.prompt).containEql('claude-c-wrapper');
    should(subject.spawns[0]?.prompt).not.containEql('claude-b-wrapper');
  });
});
