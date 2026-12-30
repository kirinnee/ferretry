import { describe, expect, it } from 'bun:test';
import { WardenAutoMoveService } from '../../daemon/lib/auto-move-service.ts';
import type { AutoMoveMemory } from '../../daemon/lib/auto-move.ts';
import { askedInTheHour, proposalKey } from '../../daemon/lib/move-proposal.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../daemon/lib/protocol.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';

/**
 * The hour after the notice about automatic moves, as the mover alone walks it (over the real store of Asks: `integration/moves-after-the-hour`):
 * the question it asked in the hour goes first, and only when it is closed with no word of the owner's on it does the ferret move.
 */
const START = Date.parse('2026-12-30T08:00:00.000Z');
const MINUTE = 60_000;
type Approval = NonNullable<AutoMoveMemory['sessions'][string]['proposed']>;
type Fate = 'closes' | 'stays open' | 'said No' | 'said Yes' | 'fails';

const world = (over: { from?: number; near?: boolean; aged?: boolean; fate?: Fate } = {}) => {
  let now = START;
  let ledger: AutoMoveMemory = { sessions: {} };
  let agent = 'claude-a-wrapper';
  let asked: Approval | undefined;
  let answeredYes = false;
  const keys: string[] = [];
  const moves: string[] = [];
  const withdrawn: (string | undefined)[] = [];
  const allowed = () =>
    over.from !== undefined && now >= over.from ? { allowAutoMove: true as const } : { movesLater: true as const };
  const service = new WardenAutoMoveService({
    facts: async () =>
      facts({
        now: new Date(now).toISOString(),
        ...(over.from === undefined ? {} : { movesFrom: over.from }),
        runtimes: [runtime('claude-a'), runtime('claude-b')],
        tools: [tool('claude', true)],
        credentials: [
          credential('claude-a-login', {
            ...allowed(),
            usage: {
              fiveHour: { usedPercent: 96, resetsAt: new Date(START + 300 * MINUTE).toISOString() },
              weekly: {},
            },
          }),
          credential('claude-b-login', {
            ...allowed(),
            usage: {
              fiveHour: { usedPercent: 10 },
              weekly: {},
              ...(over.aged === true ? { at: new Date(START - 60 * MINUTE).toISOString() } : {}),
            },
          }),
        ],
      }),
    launchOf: async () => ({ model: 'exact-model' }),
    agentOf: async () => agent,
    ownerHold: async () => undefined,
    blockingJobs: async () => [],
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async (_id, request) => {
      moves.push(request.agent);
      agent = request.agent;
    },
    resume: async () => undefined,
    ledger: {
      read: async () => ledger,
      write: async memory => {
        ledger = memory;
      },
    },
    approvals: async (_id, from, _since, askId) => {
      const row = asked?.from === from && (askId === undefined || asked.askId === askId) ? asked : undefined;
      return {
        open: row === undefined || row.rejected === true || answeredYes ? 0 : 1,
        rejected: row?.rejected === true,
        ...(row === undefined || answeredYes ? {} : { approval: row }),
        ...(answeredYes && askId !== undefined
          ? { answeredYes: { askId, raiseKey: keys[0] ?? '', at: new Date(now).toISOString() } }
          : {}),
      };
    },
    withdraw: async (_id, _from, askId) => {
      withdrawn.push(askId);
      if (over.fate === 'fails') throw new Error('Asks did not answer');
      if (over.fate === 'said Yes') answeredYes = true;
      else if (over.fate === 'said No' && asked !== undefined)
        asked = { ...asked, rejected: true, rejectedAt: new Date(now).toISOString() };
      else if (over.fate !== 'stays open') asked = undefined;
    },
    propose: async proposal => {
      const raiseKey = proposalKey(proposal);
      if (raiseKey === undefined) throw new Error('the question has no key');
      keys.push(raiseKey);
      asked = {
        askId: `A${String(keys.length)}`,
        at: new Date(now).toISOString(),
        from: proposal.from,
        trigger: proposal.trigger,
        raiseKey,
      };
      return 'raised';
    },
    notifyOwner: async () => undefined,
    emit: async () => undefined,
    journal: { record: () => undefined },
  });
  const ferret = {
    config: { id: 's1', mode: 'auto', harness: 'claude', model: 'exact-model' },
    state: over.near === true ? { status: 'running', turnState: 'your-turn' } : { status: 'rate_limited' },
    hasLiveMonitor: true,
  };
  return {
    keys,
    moves,
    withdrawn,
    later: (minutes: number) => {
      now += minutes * MINUTE;
    },
    look: async () =>
      await service.run({
        fleet: [{ ...ferret, config: { ...ferret.config, agent } } as WardenSessionView],
        config: {
          ...DEFAULT_WARDEN_CONFIG,
          autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, when: ['rate_limited'] },
        },
        nowMs: now,
      }),
  };
};

describe('a question the Warden asked only because the hour ran', () => {
  it('should stand while the hour runs, say that the Warden goes on without an answer, and go before the ferret moves', async () => {
    const w = world({ from: START + 60 * MINUTE });
    await w.look();
    expect(w.keys.map(askedInTheHour)).toEqual([true]);
    w.later(1);
    const [row] = (await w.look()).actions;
    expect(row?.detail).toContain('Without an answer the Warden decides by itself once automatic moves have begun.');
    expect([w.moves, w.withdrawn]).toEqual([[], []]);
    w.later(60);
    await w.look();
    expect([w.withdrawn, w.moves]).toEqual([['A1'], ['claude-b-wrapper']]);
  });

  it.each(['stays open', 'said No', 'said Yes', 'fails'] as const)(
    'should move nothing by itself when the question %s as it is taken back',
    async fate => {
      const w = world({ from: START + 60 * MINUTE, fate });
      await w.look();
      w.later(61);
      await w.look();
      expect([w.withdrawn, w.moves, w.keys.length]).toEqual([['A1'], [], 1]);
    },
  );
});

describe('a ferret near its limit while the hour runs', () => {
  it.each([
    ['the time automatic moves begin', START + 60 * MINUTE, 'automatic moves begin Dec 30, 1:00 AM PST'],
    ['an hour after a notice that does not stand yet', undefined, 'automatic moves begin one hour after the notice'],
  ] as const)('should be told %s, not that they are not allowed', async (_name, from, words) => {
    const w = world({ near: true, aged: true, ...(from === undefined ? {} : { from }) });
    const said = (await w.look()).actions.map(action => action.detail).join(' ');
    expect(said).toContain(words);
    expect(said).not.toContain('not allowed for');
    expect([w.moves, w.keys]).toEqual([[], []]);
  });
});
