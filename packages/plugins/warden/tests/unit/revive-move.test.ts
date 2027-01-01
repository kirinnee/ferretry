import { describe, it } from 'bun:test';
import should from 'should';
import { harnessOfFerret, reviveGoOn, reviveLoginBroken, reviveMoveLogin } from '../../daemon/revive-move.ts';
import {
  EMPTY_REVIVE_STATE,
  type ReviveEvent,
  type ReviveState,
  type WardenSessionView,
  WardenReviveService,
} from '../../daemon/lib/index.ts';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import {
  type AutoMoveMemory,
  type AutoMoveSessionMemory,
  EMPTY_AUTO_MOVE_MEMORY,
  WardenAutoMoveService,
} from '../../daemon/lib/index.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';

const NOW = Date.parse('2026-11-01T12:00:00.000Z');
const config: WardenConfig = {
  ...DEFAULT_WARDEN_CONFIG,
  autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, when: ['rate_limited'] },
};

const fleet = facts({
  runtimes: [runtime('claude-a'), runtime('claude-b')],
  credentials: [
    credential('claude-a-login'),
    credential('claude-b-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
  ],
  tools: [tool('claude', true)],
});
const alone = facts({
  runtimes: [runtime('claude-a')],
  credentials: [credential('claude-a-login')],
  tools: [tool('claude', true)],
});

/** The REAL mover, with ports that keep what a restart would keep (the ledger) and lose what it would lose (nothing else). */
function mover(
  options: {
    readonly hold?: string;
    readonly ledger?: { current: unknown };
    readonly asks?: { open: number };
    /** The logins the mover sees now (default: A and B). */
    readonly facts?: typeof fleet;
    /** The login the ferret is on now, as Ferrets records it. */
    readonly on?: string;
    readonly ambiguousApproval?: boolean;
  } = {},
) {
  const ledger = options.ledger ?? { current: undefined };
  const asks = options.asks ?? { open: 0 };
  const proposals: unknown[] = [];
  const moves: unknown[] = [];
  const because: string[] = [];
  const service = new WardenAutoMoveService({
    facts: async () => options.facts ?? fleet,
    launchOf: async () => ({ model: 'exact-model' }),
    ownerHold: async () => options.hold,
    blockingJobs: async () => [],
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async (...args) => {
      moves.push(args);
    },
    propose: async (proposal, why) => {
      proposals.push(proposal);
      because.push(why);
      asks.open = 1;
      return 'raised';
    },
    resume: async () => undefined,
    agentOf: async () => options.on ?? 'claude-a-wrapper',
    ledger: {
      read: async () => ledger.current,
      write: async memory => {
        ledger.current = memory;
      },
    },
    notifyOwner: async () => undefined,
    emit: async () => undefined,
    journal: { record: () => undefined },
    approvals: async () => ({
      open: asks.open,
      rejected: false,
      ...(asks.open === 0 || options.ambiguousApproval
        ? {}
        : {
            approval: {
              askId: 'A1',
              at: new Date(NOW).toISOString(),
              from: 'claude-a-wrapper',
              trigger: 'verdict',
            } satisfies NonNullable<AutoMoveSessionMemory['proposed']>,
          }),
    }),
  });
  return { service, proposals, moves, because, ledger, asks };
}

const moveLogin = (m: Pick<ReturnType<typeof mover>, 'service'>) =>
  reviveMoveLogin({
    harnessOf: async () => 'claude',
    mover: () => m.service,
  });

describe('the revive asking for another login, through the real mover', () => {
  it('should be proposed, and nothing moved, when a login can take the ferret', async () => {
    // Arrange
    const m = mover();

    // Act
    const attempt = await moveLogin(m)(
      's1',
      'claude-a-wrapper',
      config,
      NOW,
      'it died 3 times in a row on claude-a-wrapper',
    );

    // Assert
    should(attempt).deepEqual({ kind: 'proposed', agent: 'claude-b-wrapper' });
    should(m.proposals).have.length(1);
    // `config` has the automatic moves ON: the third death in a row still only PROPOSES, no login is changed by itself
    should(config.autoMove.enabled).be.true();
    should(m.moves).eql([]);
    should(m.because).deepEqual(['it died 3 times in a row on claude-a-wrapper']);
  });

  it('should be NONE only when no login of the machine can take it, and ask nothing', async () => {
    // Arrange
    const m = mover({ facts: alone });

    // Act
    const attempt = await moveLogin(m)('s1', 'claude-a-wrapper', config, NOW, 'x');

    // Assert
    should(attempt.kind).equal('none');
    should(m.proposals).have.length(0);
  });

  it('should be HELD after a daemon restart that lost the revive state but kept the raised approval', async () => {
    // Arrange: the first sweep raises the approval; the ledger and the ask survive; a NEW mover instance is built (the restart).
    const ledger: { current: unknown } = { current: undefined };
    const asks = { open: 0 };
    const first = mover({ ledger, asks });
    await moveLogin(first)('s1', 'claude-a-wrapper', config, NOW, 'x');
    should((ledger.current as AutoMoveMemory | undefined) ?? EMPTY_AUTO_MOVE_MEMORY).not.equal(EMPTY_AUTO_MOVE_MEMORY);
    const restarted = mover({ ledger, asks });

    // Act
    const attempt = await moveLogin(restarted)('s1', 'claude-a-wrapper', config, NOW + 60_000, 'x');

    // Assert
    should(attempt.kind).equal('held');
    should((attempt as { reason: string }).reason).containEql('already asked');
    should(restarted.proposals).have.length(0);
  });

  it('should be HELD while the owner holds the ferret', async () => {
    // Arrange
    const m = mover({ hold: 'you are typing in it' });

    // Act
    const attempt = await moveLogin(m)('s1', 'claude-a-wrapper', config, NOW, 'x');

    // Assert
    should(attempt).deepEqual({ kind: 'held', reason: 'not moved: you are typing in it' });
  });

  it('should be HELD when the approval could not be raised, or the logins could not be read', async () => {
    // Arrange
    const unread = moveLogin({
      service: new WardenAutoMoveService({
        ...(mover().service as unknown as { ports: ConstructorParameters<typeof WardenAutoMoveService>[0] }).ports,
        facts: async () => Promise.reject(new Error('the usage cache is gone')),
      }),
    });
    const refused = mover();
    const broken = new WardenAutoMoveService({
      ...(refused.service as unknown as { ports: ConstructorParameters<typeof WardenAutoMoveService>[0] }).ports,
      propose: async () => ({ refused: 'the board is full' }),
    });

    // Act
    const noFacts = await unread('s1', 'claude-a-wrapper', config, NOW, 'x');
    const noAsk = await moveLogin({ service: broken })('s1', 'claude-a-wrapper', config, NOW, 'x');

    // Assert
    should(noFacts.kind).equal('held');
    should((noFacts as { reason: string }).reason).containEql('the usage cache is gone');
    should(noAsk.kind).equal('held');
    should((noAsk as { reason: string }).reason).containEql('the board is full');
  });

  it('should be HELD when nothing can say which harness the ferret runs or the mover does not exist yet', async () => {
    // Arrange
    const noHarness = reviveMoveLogin({
      harnessOf: async () => undefined,
      mover: () => mover().service,
    });
    const noMover = reviveMoveLogin({
      harnessOf: async () => 'claude',
      mover: () => undefined,
    });

    // Act / Assert
    should((await noHarness('s1', 'claude-a-wrapper', config, NOW, 'x')).kind).equal('held');
    should((await noMover('s1', 'claude-a-wrapper', config, NOW, 'x')).kind).equal('held');
  });

  it('should be HELD when the mover throws a plain value', async () => {
    // Arrange
    const throwing = reviveMoveLogin({
      harnessOf: async () => 'claude',
      mover: () => ({
        failover: async () => Promise.reject('the mover is down'),
        goOn: async () => ({ kind: 'not_struck' }),
        struckNow: async () => false,
        brokenNow: async () => false,
      }),
    });

    // Act / Assert
    should(await throwing('s1', 'claude-a-wrapper', config, NOW, 'x')).deepEqual({
      kind: 'held',
      reason: 'the mover is down',
    });
  });
});

describe('the revive going on to another login for a ferret that died on a login the Warden struck off', () => {
  const failover = async (): Promise<never> => Promise.reject(new Error('unused'));
  const viewOf = {
    config: { id: 's1', agent: 'claude-b-wrapper', mode: 'auto' },
    state: { status: 'failed' },
  } as never;

  it('should hand the answer of the mover through, and say not struck off when there is no mover yet', async () => {
    // Arrange
    const answers = [{ kind: 'moved' }, { kind: 'held', reason: 'nobody' }] as const;
    let at = 0;
    const port = reviveGoOn({
      mover: () => ({
        failover,
        goOn: async () => answers[at++] as never,
        struckNow: async () => false,
        brokenNow: async () => false,
      }),
    });

    // Act / Assert
    should(await port(viewOf, config, NOW)).deepEqual({ kind: 'moved' });
    should(await port(viewOf, config, NOW)).deepEqual({ kind: 'held', reason: 'nobody' });
    should(await reviveGoOn({ mover: () => undefined })(viewOf, config, NOW)).deepEqual({ kind: 'not_struck' });
  });

  it('should be HELD, never a start on that login, when the mover throws', async () => {
    // Arrange
    const port = reviveGoOn({
      mover: () => ({
        failover,
        goOn: async () => Promise.reject(new Error('the mover is down')),
        struckNow: async () => false,
        brokenNow: async () => false,
      }),
    });

    // Act / Assert
    should(await port(viewOf, config, NOW)).deepEqual({ kind: 'held', reason: 'the mover is down' });
  });
});

describe('the revive end to end: a login that cannot be moved to never means a resume while an approval may be open', () => {
  const diedAt = new Date(NOW - 60_000).toISOString();
  const gone: ReviveEvent = { type: 'session.exited', time: diedAt, data: { status: 'failed', pane: 'gone' } };
  const streak = {
    login: 'claude-a-wrapper',
    times: [new Date(NOW - 360_000).toISOString(), new Date(NOW - 120_000).toISOString()],
  };
  const third: ReviveState = {
    ...EMPTY_REVIVE_STATE,
    sessions: {
      s1: { revivedAt: streak.times[1] as string, attempts: 2, crashRevives: 0, streak, recent: streak.times },
    },
  };

  /** Runs one revive sweep of the ferret's third death against `move`, and counts the resumes. */
  async function sweep(move: ReturnType<typeof mover>) {
    const resumed: string[] = [];
    const service = new WardenReviveService({
      events: { read: async () => [gone], emit: async () => undefined },
      resume: async id => {
        resumed.push(id);
        return { ok: true };
      },
      tmuxReady: async () => true,
      autoResume: async () => true,
      sleep: async () => undefined,
      notifyOwner: async () => undefined,
      moveLogin: moveLogin(move),
      journal: { record: () => undefined },
    });
    const view = {
      config: { id: 's1', mode: 'auto', agent: 'claude-a-wrapper' },
      state: { status: 'failed', finishedAt: diedAt },
      hasLiveMonitor: false,
    } as unknown as WardenSessionView;
    const result = await service.run(
      { fleet: [view], config: { ...config, revive: { ...config.revive } }, revive: third, nowMs: NOW },
      async () => undefined,
    );
    return { resumed, result };
  }

  it('should resume nothing after a restart when the approval is open and B is no longer eligible', async () => {
    // Arrange: A->B was proposed and raised; the daemon restarted before the revive saved; B is no longer a login that can take it.
    const ledger: { current: unknown } = { current: undefined };
    const asks = { open: 0 };
    await moveLogin(mover({ ledger, asks }))('s1', 'claude-a-wrapper', config, NOW - 90_000, 'x');
    const restarted = mover({ ledger, asks, facts: alone });

    // Act
    const { resumed, result } = await sweep(restarted);

    // Assert
    should(resumed).deepEqual([]);
    should(result.revived.size).equal(0);
    should(result.actions.map(action => action.outcome)).deepEqual(['held']);
    should(restarted.proposals).have.length(0);
  });

  it('should resume nothing while the owner holds the ferret, though no login could take it', async () => {
    // Act
    const { resumed, result } = await sweep(mover({ facts: alone, hold: 'you are typing in it' }));

    // Assert
    should(resumed).deepEqual([]);
    should(result.actions.map(action => action.outcome)).deepEqual(['held']);
  });

  it('should resume nothing when the ferret is no longer on the login it died on', async () => {
    // Act
    const { resumed } = await sweep(mover({ facts: alone, on: 'claude-b-wrapper' }));

    // Assert
    should(resumed).deepEqual([]);
  });

  it('should resume where it was only when every guard passed and no login can take it', async () => {
    // Act
    const { resumed, result } = await sweep(mover({ facts: alone }));

    // Assert
    should(resumed).deepEqual(['s1']);
    should(result.revived.has('s1')).equal(true);
  });

  it('should resume nothing when Ferrets names A but the runtime catalog has no A', async () => {
    // Arrange: the session identity still matches, but nothing establishes its source login.
    const unknown = facts({ runtimes: [], credentials: [], tools: [tool('claude', true)] });

    // Act
    const { resumed, result } = await sweep(mover({ facts: unknown }));

    // Assert
    should(resumed).deepEqual([]);
    should(result.actions.map(action => action.outcome)).deepEqual(['held']);
  });

  it('should resume nothing when no target exists and an approval has an ambiguous identity', async () => {
    // Act
    const { resumed, result } = await sweep(mover({ facts: alone, asks: { open: 1 }, ambiguousApproval: true }));

    // Assert
    should(resumed).deepEqual([]);
    should(result.actions[0]?.detail).containEql('could not be checked');
  });
});

describe('a ferret’s harness', () => {
  it('should be read from its summary, and unknown when it cannot be read or named', async () => {
    // Arrange
    const family = (key: string) => (key === 'claude-code' ? ('claude' as const) : undefined);

    // Act / Assert
    should(await harnessOfFerret(async () => ({ harness: 'claude-code' }), family)('s1')).equal('claude');
    should(await harnessOfFerret(async () => undefined, family)('s1')).equal(undefined);
    should(await harnessOfFerret(async () => Promise.reject(new Error('gone')), family)('s1')).equal(undefined);
  });
});

describe('the revive asking whether the login a ferret stands on is struck off', () => {
  const viewOf = {
    config: { id: 's1', agent: 'claude-b-wrapper', mode: 'auto' },
    state: { status: 'failed' },
  } as never;
  const failover = async (): Promise<never> => Promise.reject(new Error('unused'));
  const mover = (brokenNow: () => Promise<boolean>) => () => ({
    failover,
    goOn: async () => ({ kind: 'not_struck' as const }),
    struckNow: async () => false,
    brokenNow,
  });

  it('should hand the answer of the mover through, and say no when there is no mover, or it throws', async () => {
    should(await reviveLoginBroken({ mover: mover(async () => true) })(viewOf, NOW)).equal(true);
    should(await reviveLoginBroken({ mover: mover(async () => false) })(viewOf, NOW)).equal(false);
    should(await reviveLoginBroken({ mover: () => undefined })(viewOf, NOW)).equal(false);
    should(await reviveLoginBroken({ mover: mover(() => Promise.reject(new Error('down'))) })(viewOf, NOW)).equal(
      false,
    );
  });
});
