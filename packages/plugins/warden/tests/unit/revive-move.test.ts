import { describe, it } from 'bun:test';
import should from 'should';
import { harnessOfFerret, reviveMoveLogin } from '../../daemon/revive-move.ts';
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
  options: { readonly hold?: string; readonly ledger?: { current: unknown }; readonly asks?: { open: number } } = {},
) {
  const ledger = options.ledger ?? { current: undefined };
  const asks = options.asks ?? { open: 0 };
  const proposals: unknown[] = [];
  const because: string[] = [];
  const service = new WardenAutoMoveService({
    facts: async () => fleet,
    ownerHold: async () => options.hold,
    blockingJobs: async () => [],
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async () => undefined,
    propose: async (proposal, why) => {
      proposals.push(proposal);
      because.push(why);
      asks.open = 1;
      return 'raised';
    },
    resume: async () => undefined,
    agentOf: async () => 'claude-a-wrapper',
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
      ...(asks.open === 0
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
  return { service, proposals, because, ledger, asks };
}

const moveLogin = (m: Pick<ReturnType<typeof mover>, 'service'>, source = fleet) =>
  reviveMoveLogin({
    harnessOf: async () => 'claude',
    facts: async () => source,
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
    should(m.because).deepEqual(['it died 3 times in a row on claude-a-wrapper']);
  });

  it('should be NONE only when no login of the machine can take it, and ask nothing', async () => {
    // Arrange
    const m = mover();

    // Act
    const attempt = await moveLogin(m, alone)('s1', 'claude-a-wrapper', config, NOW, 'x');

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
    const unread = reviveMoveLogin({
      harnessOf: async () => 'claude',
      facts: async () => Promise.reject(new Error('the usage cache is gone')),
      mover: () => mover().service,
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
    should(noFacts).deepEqual({ kind: 'held', reason: 'the logins could not be read (the usage cache is gone)' });
    should(noAsk.kind).equal('held');
    should((noAsk as { reason: string }).reason).containEql('the board is full');
  });

  it('should be HELD when nothing can say which harness the ferret runs or the mover does not exist yet', async () => {
    // Arrange
    const noHarness = reviveMoveLogin({
      harnessOf: async () => undefined,
      facts: async () => fleet,
      mover: () => mover().service,
    });
    const noMover = reviveMoveLogin({
      harnessOf: async () => 'claude',
      facts: async () => fleet,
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
      facts: async () => fleet,
      mover: () => ({ failover: async () => Promise.reject('the mover is down') }),
    });

    // Act / Assert
    should(await throwing('s1', 'claude-a-wrapper', config, NOW, 'x')).deepEqual({
      kind: 'held',
      reason: 'the mover is down',
    });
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
