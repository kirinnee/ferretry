import { describe, expect, test } from 'bun:test';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { StateAutoMoveLedger, StateWardenStateStore } from '../../daemon/adapters/state-store.ts';
import { WardenAutoMoveService, type WardenAutoMovePorts } from '../../daemon/lib/auto-move-service.ts';
import { DEFAULT_WARDEN_CONFIG, type WardenConfig } from '../../daemon/lib/protocol.ts';
import { type AutoMoveMemory, parseAutoMoveMemory } from '../../daemon/lib/auto-move.ts';
import { type MoveProposal, proposalKey, proposalOfKey, proposalWords } from '../../daemon/lib/move-proposal.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { findAll } from '../../daemon/ask-reads.ts';
import { wardenAsks, refusingRaises } from '../support/asks.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';
import { wardenState } from '../support/kernel.ts';

const A = 'claude-a-wrapper';
const B = 'claude-b-wrapper';
const C = 'claude-c-wrapper';
const settings: WardenConfig = {
  ...DEFAULT_WARDEN_CONFIG,
  autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, when: ['rate_limited'] },
};
const view = (agent: string, status = 'rate_limited') =>
  ({
    config: { id: 's1', mode: 'auto', agent, harness: 'claude', model: 'exact-model' },
    state: { status },
    hasLiveMonitor: true,
  }) as WardenSessionView;

function world() {
  const w = wardenAsks();
  const state = wardenState();
  const ledger = new StateAutoMoveLedger(state);
  const activity = new StateWardenStateStore(state);
  const agenda = new AsksWardenAgenda(w.asks, new NoticeEntries());
  let agent = A;
  let marked = true;
  let stale = false;
  let unread = false;
  let refuseRaise = false;
  let onFacts = () => {};
  let onMove = () => {};
  let onApprovals = () => {};
  const raises: string[] = [];
  const moves: string[] = [];
  const now = () => Date.parse('2026-12-08T12:00:00Z') + w.store.clock * 1000;
  const tick = () => {
    w.store.clock += 60;
  };
  const ports: WardenAutoMovePorts = {
    facts: async () => {
      onFacts();
      if (unread) throw new Error('Logins unreadable');
      return facts({
        runtimes: [runtime('claude-a'), runtime('claude-b'), runtime('claude-c')],
        credentials: ['a', 'b', 'c'].map(name =>
          credential(`claude-${name}-login`, {
            ...(marked ? { allowAutoMove: true } : {}),
            usage: {
              fiveHour: { usedPercent: 10 },
              weekly: {},
              ...(stale && name === 'b' ? { at: '2020-01-01T00:00:00.000Z' } : {}),
            },
          }),
        ),
        tools: [tool('claude', true)],
      });
    },
    launchOf: async () => ({ model: 'exact-model' }),
    agentOf: async () => agent,
    ownerHold: async () => undefined,
    blockingJobs: async () => [],
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async (_id, request) => {
      onMove();
      if (request.from !== agent) throw new Error('the validated source changed before the move');
      moves.push(request.agent);
      agent = request.agent;
    },
    ledger,
    approvals: async (...args) => {
      onApprovals();
      return await agenda.moveApprovals(...args);
    },
    propose: async (proposal, because, reading) => {
      raises.push(proposalKey(proposal)!);
      const writer = refuseRaise
        ? new AsksWardenAgenda(refusingRaises(w.asks, 'board full'), new NoticeEntries())
        : agenda;
      try {
        await writer.proposeMove(proposal, proposalWords(proposal, 's1', because, reading));
        return 'raised';
      } catch (error) {
        return { refused: String(error) };
      }
    },
    resume: async () => {},
    notifyOwner: async () => {},
    emit: async () => {},
    journal: { record: () => {} },
  };
  let service = new WardenAutoMoveService(ports);
  const sweep = async (snapshot = view(agent)) =>
    await service.run({ fleet: [snapshot], config: settings, nowMs: now() });
  const rows = async () =>
    await findAll(w.asks, { in: 'ferret:s1', state: ['open', 'answered', 'dismissed', 'archived'] });
  const ask = async (from = agent, to = B, episode = `h${now()}`) => {
    const proposal: MoveProposal = { sessionId: 's1', from, to, trigger: 'verdict', episode };
    await agenda.proposeMove(proposal, proposalWords(proposal, 's1', 'stuck'));
    const all = await rows();
    for (const row of all) if ((await w.asks.show(row.id))?.raiseKey === proposalKey(proposal)) return row;
    throw new Error('proposal was not raised');
  };
  const reject = async (id: string) => {
    await w.store.view('asks').answer(id as never, { effect: 'reject' }, { requestId: `reject-${id}`, by: 'host' });
  };
  const approve = async (id: string) => {
    const full = await w.asks.show(id as never);
    return await service.approve(proposalOfKey(full?.raiseKey)!, settings, now(), id);
  };
  return {
    w,
    state,
    ledger,
    activity,
    ports,
    moves,
    raises,
    sweep,
    rows,
    ask,
    reject,
    approve,
    tick,
    now,
    restart: () => {
      service = new WardenAutoMoveService(ports);
    },
    setAgent: (next: string) => {
      agent = next;
    },
    setMarked: (next: boolean) => {
      marked = next;
    },
    setStale: (next: boolean) => {
      stale = next;
    },
    setUnread: () => {
      unread = true;
    },
    setRefuseRaise: (next: boolean) => {
      refuseRaise = next;
    },
    onFacts: (callback: () => void) => {
      onFacts = callback;
    },
    onMove: (callback: () => void) => {
      onMove = callback;
    },
    onApprovals: (callback: () => void) => {
      onApprovals = callback;
    },
  };
}

describe('Warden final live move gate', () => {
  test('a delayed A snapshot cannot erase the live B stay or its owner No', async () => {
    const it = world();
    const snapshot = view(A);
    it.setAgent(B);
    it.setMarked(false);
    await it.sweep(view(B, 'working'));
    const row = await it.ask(B, C);
    await it.reject(row.id);
    it.tick();
    await it.sweep();
    const before = parseAutoMoveMemory(await it.ledger.read())!.sessions.s1;
    it.setMarked(true);
    await it.sweep(snapshot);
    expect(parseAutoMoveMemory(await it.ledger.read())!.sessions.s1?.stay).toEqual(before?.stay);
    it.tick();
    await it.sweep();
    expect(it.moves).toEqual([]);
    expect((await it.rows()).find(ask => ask.id === row.id)?.state).toBe('answered');
  });

  test('an old-stay approval stays open and refuses after a later owner No', async () => {
    const it = world();
    const old = await it.ask();
    await it.sweep(view(A, 'working'));
    it.tick();
    it.setAgent(C);
    await it.sweep(view(C, 'working'));
    it.tick();
    it.setAgent(A);
    await it.sweep(view(A, 'working'));
    const current = await it.ask(A, C, 'new-stay');
    await it.reject(current.id);
    const refused = await it.approve(old.id);
    expect(refused).toHaveProperty('refused');
    expect(String((refused as { refused: string }).refused)).toMatch(/stay|No/);
    expect(await it.approve(old.id)).toEqual(refused);
    expect(it.moves).toEqual([]);
    expect((await it.rows()).find(row => row.id === old.id)?.state).toBe('open');
    await it.sweep();
    expect(it.moves).toEqual([]);
  });

  test('a No landing during final facts prevents both automatic and approved moves', async () => {
    for (const approved of [false, true]) {
      const it = world();
      const row = approved ? await it.ask() : undefined;
      let reads = 0;
      const original = it.ports.facts;
      it.ports.facts = async () => {
        const result = await original();
        if (++reads === 2) {
          const no = await it.ask(A, C, 'late-no');
          await it.reject(no.id);
        }
        return result;
      };
      if (row) await it.approve(row.id);
      else await it.sweep();
      expect(it.moves).toEqual([]);
    }
  });

  test('a target reading becoming stale after ranking is proposed, never moved automatically', async () => {
    const it = world();
    let reads = 0;
    it.onFacts(() => {
      if (++reads === 2) it.setStale(true);
    });
    await it.sweep();
    expect(it.moves).toEqual([]);
    expect(it.raises).toHaveLength(1);
  });

  test('a source changed during the final facts read is refused', async () => {
    const it = world();
    let reads = 0;
    it.onFacts(() => {
      if (++reads === 2) it.setAgent(C);
    });
    await it.sweep();
    expect(it.moves).toEqual([]);
  });

  test('a concurrent manual move cannot switch the validated marked pair at the move port', async () => {
    const it = world();
    it.onMove(() => it.setAgent(C));
    const result = await it.sweep();
    expect(it.moves).toEqual([]);
    expect(result.actions.at(-1)?.detail).toContain('validated source changed');
  });

  test('a current exact approval can move an unmarked pair', async () => {
    const it = world();
    it.setMarked(false);
    await it.sweep();
    const [row] = await it.rows();
    expect(await it.approve(row!.id)).toBe('moved');
    expect(it.moves).toEqual([B]);
  });

  test('a newer exact owner approval can supersede an earlier No on the same login', async () => {
    const it = world();
    const old = await it.ask();
    await it.reject(old.id);
    it.tick();
    const current = await it.ask(A, C, 'owner-new-choice');
    expect(await it.approve(current.id)).toBe('moved');
    expect(it.moves).toEqual([C]);
  });

  test('an approval without an answering ID is refused', async () => {
    const it = world();
    const row = await it.ask();
    const full = await it.w.asks.show(row.id);
    const service = new WardenAutoMoveService(it.ports);
    const result = await service.approve(proposalOfKey(full!.raiseKey)!, settings, it.now(), undefined as never);
    expect(result).toHaveProperty('refused');
    expect(it.moves).toEqual([]);
  });

  test('unknown exact approval identity and unreadable live login both hold', async () => {
    for (const broken of ['identity', 'live']) {
      const it = world();
      const row = await it.ask();
      if (broken === 'identity') {
        const original = it.ports.approvals;
        it.ports.approvals = async (...args) => (args[3] ? { open: 1, rejected: false } : await original(...args));
      } else
        it.ports.agentOf = async () => {
          throw new Error('Ferrets unreadable');
        };
      expect(await it.approve(row.id)).toHaveProperty('refused');
      await it.sweep();
      expect(it.moves).toEqual([]);
    }
  });

  test('a target becoming unready at the move boundary refuses both paths', async () => {
    for (const approved of [false, true]) {
      const it = world();
      const row = approved ? await it.ask() : undefined;
      const original = it.ports.facts;
      let reads = 0;
      it.ports.facts = async () => {
        const current = await original();
        return ++reads === 2
          ? {
              ...current,
              credentials: current.credentials.map(login =>
                login.id === 'claude-b-login' ? { ...login, status: { word: 'needs_sign_in' as const } } : login,
              ),
            }
          : current;
      };
      if (row) expect(await it.approve(row.id)).toHaveProperty('refused');
      else await it.sweep();
      expect(it.moves).toEqual([]);
    }
  });

  test('unreadable final facts or approvals refuse a move', async () => {
    for (const unread of ['facts', 'asks']) {
      const it = world();
      let reads = 0;
      if (unread === 'facts')
        it.onFacts(() => {
          if (++reads === 2) it.setUnread();
        });
      else {
        const original = it.ports.approvals;
        it.ports.approvals = async (...args) => {
          if (++reads > 1) throw new Error('Asks unreadable');
          return await original(...args);
        };
      }
      await it.sweep();
      expect(it.moves).toEqual([]);
    }
  });
  test('a late unknown approval identity and an owner hold at the final gate both refuse', async () => {
    for (const failure of ['identity', 'owner']) {
      const it = world();
      let reads = 0;
      if (failure === 'identity') {
        const original = it.ports.approvals;
        it.ports.approvals = async (...args) => (++reads > 1 ? { open: 1, rejected: false } : await original(...args));
      } else it.ports.ownerHold = async () => (++reads >= 3 ? 'the owner is typing' : undefined);
      const result = await it.sweep();
      expect(it.moves).toEqual([]);
      expect(result.actions[0]?.detail).toMatch(/identity|owner is typing/);
    }
  });

  test('an approval appearing at the final read is held as unanswered without attributing a No', async () => {
    const it = world();
    const original = it.ports.facts;
    let reads = 0;
    it.ports.facts = async () => {
      const result = await original();
      if (++reads === 2) await it.ask(A, C, 'late-open');
      return result;
    };
    const result = await it.sweep();
    expect(it.moves).toEqual([]);
    expect(result.actions[0]?.detail).toContain('still unanswered');
    expect(result.actions[0]?.detail).not.toContain('your No');
  });

  test('a transient final Asks outage retries successfully after recovery', async () => {
    const it = world();
    const original = it.ports.approvals;
    let reads = 0;
    it.ports.approvals = async (...args) => {
      if (++reads === 2) throw new Error('Asks unreadable');
      return await original(...args);
    };
    await it.sweep();
    expect(it.moves).toEqual([]);
    it.ports.approvals = original;
    await it.sweep();
    expect(it.moves).toEqual([B]);
  });
});

describe('durable move proposal intent and Activity', () => {
  test('a refused raise retries the exact same key after restart, then resolves its identity', async () => {
    const it = world();
    it.setMarked(false);
    it.setRefuseRaise(true);
    await it.sweep();
    expect(await it.rows()).toHaveLength(0);
    it.tick();
    it.restart();
    it.setRefuseRaise(false);
    await it.sweep();
    expect(await it.rows()).toHaveLength(1);
    expect(new Set(it.raises).size).toBe(1);
    expect(parseAutoMoveMemory(await it.ledger.read())!.sessions.s1?.proposed?.askId).toBeDefined();
  });

  test('a crash after intent but before raise replays the stored key, even in a later hour', async () => {
    const it = world();
    const proposal: MoveProposal = { sessionId: 's1', from: A, to: B, trigger: 'verdict', episode: 'original' };
    await it.ledger.write({
      sessions: {
        s1: {
          moves: [],
          proposed: {
            at: new Date(it.now()).toISOString(),
            from: A,
            trigger: 'verdict',
            raiseKey: proposalKey(proposal),
            because: 'stuck',
          },
        },
      },
    } as AutoMoveMemory);
    it.tick();
    it.restart();
    await it.sweep();
    expect(it.raises).toEqual([proposalKey(proposal)!]);
    expect(await it.rows()).toHaveLength(1);
    expect(it.moves).toEqual([]);
  });

  test('an unresolved raise has its own reason and no nonexistent approval instruction', async () => {
    const it = world();
    it.setMarked(false);
    it.setRefuseRaise(true);
    await it.sweep();
    const result = await it.sweep();
    expect(result.actions[0]?.detail).toMatch(/intent|not.*raised|unresolved/i);
    expect(result.actions[0]?.detail).not.toMatch(/Open the move approval|your No/);
    expect(it.moves).toEqual([]);
  });

  test('a corrupt persisted raise key holds without changing the owner decision', async () => {
    const it = world();
    await it.ledger.write({
      sessions: {
        s1: {
          moves: [],
          proposed: { at: new Date(it.now()).toISOString(), from: A, trigger: 'verdict', raiseKey: 'wrong-key' },
        },
      },
    });
    const result = await it.sweep();
    expect(it.moves).toEqual([]);
    expect(it.raises).toEqual([]);
    expect(result.actions[0]?.detail).toContain('could not be checked');
  });

  test('a definitely uncommitted legacy placeholder clears after a complete healthy Asks scan', async () => {
    const it = world();
    await it.ledger.write({
      sessions: {
        s1: {
          moves: [],
          held: 'rate_limited|' + A + '|failed',
          proposed: { at: new Date(it.now()).toISOString(), from: A, trigger: 'rate_limited' },
        },
      },
    });
    await it.sweep();
    expect(it.moves).toEqual([B]);
    expect(it.raises).toEqual([]);
  });

  test('a legacy cached owner No without an ID holds instead of being cleared as an uncommitted intent', async () => {
    const it = world();
    await it.ledger.write({
      sessions: {
        s1: {
          moves: [],
          proposed: { at: new Date(it.now()).toISOString(), from: A, trigger: 'verdict', rejected: true },
        },
      },
    });
    const result = await it.sweep();
    expect(it.moves).toEqual([]);
    expect(it.raises).toEqual([]);
    expect(result.actions[0]?.detail).toContain('could not be checked');
  });

  test('a new open approval cannot hide a cached owner No whose exact identity is unreadable', async () => {
    const it = world();
    await it.ledger.write({
      sessions: {
        s1: {
          moves: [],
          proposed: { at: new Date(it.now()).toISOString(), from: A, trigger: 'verdict', rejected: true },
        },
      },
    });
    const row = await it.ask();
    expect(await it.approve(row.id)).toHaveProperty('refused');
    expect(it.moves).toEqual([]);
    expect((await it.rows()).find(ask => ask.id === row.id)?.state).toBe('open');
  });

  test('an unanswered approval never attributes a No, and a known reset flap stays quiet', async () => {
    const it = world();
    await it.ask();
    const resetAt = it.now() + 3600000;
    const limited = { ...view(A), state: { ...view(A).state, quota: { resetAt } } };
    const first = await it.sweep(limited);
    expect(first.actions[0]?.detail).toContain('unanswered');
    expect(first.actions[0]?.detail).not.toContain('your No');
    it.tick();
    await it.sweep(view(A, 'working'));
    expect((await it.sweep(limited)).actions).toEqual([]);
    const next = { ...limited, state: { ...limited.state, quota: { resetAt: resetAt + 3600000 } } };
    expect((await it.sweep(next)).actions).toHaveLength(1);
  });

  test('the veto marker and Activity row survive together without a sweep Activity write', async () => {
    const it = world();
    const row = await it.ask();
    await it.reject(row.id);
    await it.sweep(); // Intentionally never hand returned actions to the sweep writer.
    const stored = (await it.activity.read()) as { actions?: { detail: string }[] };
    expect(stored.actions).toHaveLength(1);
    expect(stored.actions![0]!.detail).toContain('your No');
    it.restart();
    it.tick();
    expect((await it.sweep()).actions).toEqual([]);
    expect(((await it.activity.read()) as typeof stored).actions).toHaveLength(1);
  });

  test('a failed atomic Activity write leaves no durable marker and retries on restart', async () => {
    const it = world();
    const row = await it.ask();
    await it.reject(row.id);
    const original = it.ports.ledger.write.bind(it.ledger);
    let failed = false;
    it.ports.ledger.write = async (memory, actions) => {
      if (!failed && actions?.length) {
        failed = true;
        throw new Error('disk unavailable');
      }
      await original(memory, actions);
    };
    await it.sweep().catch(() => {});
    expect(parseAutoMoveMemory(await it.ledger.read())?.sessions.s1?.vetoTold).toBeUndefined();
    it.restart();
    await it.sweep();
    expect(((await it.activity.read()) as { actions: unknown[] }).actions).toHaveLength(1);
  });
});
