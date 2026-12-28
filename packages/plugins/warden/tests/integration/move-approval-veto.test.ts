import { describe, expect, test } from 'bun:test';
import type { AsksApiV2, AskRef } from '@ferretry/core-asks/contract/v2';
import { asksRig } from '../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import { AsksRetentionDb } from '../../../../core/asks/daemon/adapters/store/retention-db.ts';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { WardenAutoMoveService } from '../../daemon/lib/auto-move-service.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../daemon/lib/protocol.ts';
import { type AutoMoveMemory } from '../../daemon/lib/auto-move.ts';
import { proposalOfKey, proposalKey, proposalWords, type MoveProposal } from '../../daemon/lib/move-proposal.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';
import type { AgentJob } from '../../daemon/lib/foreign.ts';
import type { ApprovedWaitsFile } from '../../contract/approved-waits.ts';

const DAY = 86_400_000;
const START = Date.parse('2026-11-01T12:00:00.000Z');
const config = {
  ...DEFAULT_WARDEN_CONFIG,
  autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, when: ['rate_limited' as const] },
};
const proposal: MoveProposal = {
  sessionId: 'f1',
  from: 'claude-a-wrapper',
  to: 'claude-b-wrapper',
  trigger: 'verdict',
  episode: 'h1',
};
const gate = () => {
  let release = () => {};
  const promise = new Promise<void>(resolve => {
    release = resolve;
  });
  return { promise, release };
};

async function world() {
  let now = START;
  const rig = await asksRig({ now: () => new Date(now).toISOString() });
  const api = rig.service().view('warden');
  const owner = rig.service().view('agenda');
  let beforeShow: (() => Promise<void>) | undefined;
  let unread = false;
  let answerActor: string | undefined;
  let closed = 0;
  const asks = new Proxy(api, {
    get(target, key) {
      if (key === 'close')
        return () => {
          closed += 1;
          throw new Error('Warden must never close an approval');
        };
      if (key === 'find')
        return async (...args: Parameters<AsksApiV2['find']>) => {
          if (unread) throw new Error('Asks unavailable');
          return await target.find(...args);
        };
      if (key === 'answers')
        return async (...args: Parameters<AsksApiV2['answers']>) => {
          const page = await target.answers(...args);
          return answerActor === undefined
            ? page
            : { ...page, rows: page.rows.map(answer => ({ ...answer, by: answerActor! })) };
        };
      if (key === 'show')
        return async (ref: AskRef) => {
          await beforeShow?.();
          return await target.show(ref);
        };
      const value: unknown = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const agenda = new AsksWardenAgenda(asks, new NoticeEntries());
  let ledger: AutoMoveMemory = { sessions: {} };
  let agent = proposal.from;
  let marked = true;
  let failIdentityWrite = false;
  let stale = false;
  let refuseRaise = false;
  let beforeFacts: (() => void) | undefined;
  let beforeMove: (() => void) | undefined;
  let running: readonly AgentJob[] = [];
  let waitsFile: ApprovedWaitsFile = { format: 1, waits: {}, ranOut: {} };
  const moves: string[] = [];
  const buzzes: string[] = [];
  const proposals: MoveProposal[] = [];
  const mover = new WardenAutoMoveService({
    facts: async () => {
      beforeFacts?.();
      return facts({
        now: new Date(now).toISOString(),
        runtimes: [runtime('claude-a'), runtime('claude-b')],
        tools: [tool('claude', true)],
        credentials: ['claude-a-login', 'claude-b-login'].map(id =>
          credential(id, {
            ...(marked ? { allowAutoMove: true as const } : {}),
            usage: {
              fiveHour: { usedPercent: 10 },
              weekly: {},
              ...(stale && id === 'claude-b-login' ? { at: new Date(START - DAY).toISOString() } : {}),
            },
          }),
        ),
      });
    },
    launchOf: async () => ({ model: 'exact-model' }),
    agentOf: async () => agent,
    ownerHold: async () => undefined,
    blockingJobs: async () => running,
    waits: {
      read: async () => waitsFile,
      update: async change => {
        waitsFile = change(waitsFile);
        return waitsFile;
      },
    },
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async (_id, request) => {
      beforeMove?.();
      if (request.from !== agent) throw new Error('the validated source changed before the move');
      moves.push(request.agent);
      agent = request.agent;
    },
    resume: async () => {},
    ledger: {
      read: async () => ledger,
      write: async memory => {
        if (failIdentityWrite && memory.sessions.f1?.proposed?.askId !== undefined) {
          failIdentityWrite = false;
          throw new Error('crash before exact approval identity was saved');
        }
        ledger = memory;
      },
    },
    approvals: async (...args) => await agenda.moveApprovals(...args),
    propose: async (next, _because, reading, standing, ranOut) => {
      proposals.push(next);
      if (refuseRaise) return { refused: 'board full' };
      await agenda.proposeMove(next, proposalWords(next, 'f1', 'limit', reading, standing, ranOut));
      return 'raised';
    },
    notifyOwner: async notice => {
      buzzes.push(notice.title);
    },
    emit: async () => {},
    journal: { record: () => {} },
  });
  api.registerSource({
    apply: async answer => {
      if (answer.answer.effect !== 'approve') return 'applied';
      const next = proposalOfKey(answer.raiseKey);
      return next === undefined
        ? { refused: 'no proposal' }
        : await mover
            .approve(next, config, now, answer.ask)
            .then(result => (result === 'moved' || result === 'waiting' ? ('applied' as const) : result));
    },
  });
  const sweep = async (status = 'rate_limited', snapshotAgent = agent) =>
    await mover.run({
      config,
      nowMs: now,
      fleet: [
        {
          config: { id: 'f1', mode: 'auto', agent: snapshotAgent, harness: 'claude', model: 'exact-model' },
          state: { status },
          hasLiveMonitor: true,
        } as WardenSessionView,
      ],
    });
  const seed = async (next: MoveProposal = proposal) => {
    const before = new Set((await api.find({ state: ['open'] })).rows.map(row => row.id));
    await agenda.proposeMove(next, proposalWords(next, 'f1', 'investigation'));
    const row = (await api.find({ state: ['open'] })).rows.find(row => !before.has(row.id));
    if (row === undefined) throw new Error('missing approval');
    return row.id;
  };
  return {
    rig,
    api,
    owner,
    agenda,
    mover,
    sweep,
    seed,
    moves,
    buzzes,
    proposals,
    ledger: () => ledger,
    closed: () => closed,
    later: (days = 30) => {
      now = START + days * DAY;
    },
    clock: (ms: number) => {
      now = START + ms;
    },
    jobs: (next: readonly AgentJob[]) => {
      running = next;
    },
    waitsFile: () => waitsFile,
    setAgent: (value: string) => {
      agent = value;
    },
    unmark: () => {
      marked = false;
    },
    mark: () => {
      marked = true;
    },
    loseIdentityWrite: () => {
      failIdentityWrite = true;
    },
    outage: () => {
      unread = true;
    },
    actor: (by: string) => {
      answerActor = by;
    },
    stale: () => {
      stale = true;
    },
    beforeFacts: (hook: () => void) => {
      beforeFacts = hook;
    },
    beforeMove: (hook: () => void) => {
      beforeMove = hook;
    },
    refuseRaise: (value: boolean) => {
      refuseRaise = value;
    },
    plantMemory: (value: AutoMoveMemory) => {
      ledger = value;
    },
    pauseShow: (hook: () => Promise<void>) => {
      beforeShow = hook;
    },
  };
}

describe('Warden permanent approval holds with the real Asks queue and database', () => {
  for (const state of ['open', 'reject', 'clear', 'archived-reject', 'archived-clear'] as const)
    test(`recovers ${state} after a crash lost the ledger, never moves or closes it`, async () => {
      const w = await world();
      try {
        const id = await w.seed();
        if (state.includes('reject'))
          await w.owner.answer(id, { effect: 'reject' }, { requestId: 'reject', by: 'host' });
        if (state.includes('clear'))
          await w.owner.close(id, { reason: 'dismissed' }, { requestId: 'clear', by: 'host' });
        if (state.startsWith('archived')) await new AsksRetentionDb(w.rig.store()).archive({ id });
        w.later();
        const first = await w.sweep();
        const second = await w.sweep();
        const recovered = w.ledger().sessions.f1?.proposed;
        expect(recovered?.askId).toBe(id);
        expect(recovered?.at).toBe(new Date(START).toISOString());
        expect(recovered?.rejected === true).toBe(state !== 'open');
        expect(first.actions).toHaveLength(1);
        expect(first.actions[0]?.detail).toContain('Automatic moves off claude-a-wrapper stay off');
        expect(second.actions).toHaveLength(0);
        expect(w.moves).toEqual([]);
        expect(w.proposals).toEqual([]);
        expect(w.closed()).toBe(0);
        expect(w.buzzes).toEqual([]);
      } finally {
        await w.rig.dispose();
      }
    });

  test('an Approve in the Asks queue completes while a sweep holds the Warden lock: no close or late timed-out move', async () => {
    const w = await world();
    const entered = gate(),
      release = gate(),
      applying = gate();
    try {
      const id = await w.seed();
      w.later();
      let once = true;
      w.pauseShow(async () => {
        if (!once) return;
        once = false;
        entered.release();
        await release.promise;
      });
      w.api.registerSource({
        apply: async answer => {
          applying.release();
          const next = proposalOfKey(answer.raiseKey);
          if (next === undefined) return { refused: 'no proposal' };
          const result = await w.mover.approve(next, config, START + 30 * DAY, answer.ask);
          return result === 'moved' || result === 'waiting' ? 'applied' : result;
        },
      });
      const sweeping = w.sweep();
      await entered.promise;
      const answering = w.owner.answer(id, { effect: 'approve' }, { requestId: 'approve', by: 'host' });
      await applying.promise;
      release.release();
      await sweeping;
      await answering;
      expect(w.moves).toEqual(['claude-b-wrapper']);
      expect((await w.api.show(id))?.state).toBe('answered');
      expect(w.closed()).toBe(0);
      await w.sweep();
      expect(w.moves).toHaveLength(1);
    } finally {
      release.release();
      await w.rig.dispose();
    }
  });

  test('an Asks outage holds both marked moves and new proposals', async () => {
    const w = await world();
    try {
      w.outage();
      await w.sweep();
      w.unmark();
      await w.sweep();
      expect(w.moves).toEqual([]);
      expect(w.proposals).toEqual([]);
    } finally {
      await w.rig.dispose();
    }
  });

  test('a durable intent recovers an owner Reject when saving the raised ask identity failed', async () => {
    const w = await world();
    try {
      w.unmark();
      w.loseIdentityWrite();
      const failed = await w.sweep().catch((error: Error) => error);
      expect(failed).toBeInstanceOf(Error);
      expect(w.ledger().sessions.f1?.proposed?.askId).toBeUndefined();
      const [row] = (await w.api.find({ state: ['open'] })).rows;
      if (row === undefined) throw new Error('the crash lost the approval');
      await w.owner.answer(row.id, { effect: 'reject' }, { requestId: 'reject-after-crash', by: 'host' });
      w.mark();
      await w.sweep();
      expect(w.ledger().sessions.f1?.proposed?.askId).toBe(row.id);
      expect(w.ledger().sessions.f1?.proposed?.rejected).toBe(true);
      expect(w.moves).toEqual([]);
      expect(w.proposals).toHaveLength(1);
    } finally {
      await w.rig.dispose();
    }
  });

  test('a lead Clear is never an owner veto, including after archival', async () => {
    const w = await world();
    try {
      w.unmark();
      await w.sweep();
      const id = w.ledger().sessions.f1?.proposed?.askId as AskRef;
      expect(id).toBeDefined();
      await w.owner.close(id, { reason: 'dismissed' }, { requestId: 'clear', by: 'host' });
      // Historical Clear read with a lead actor: Warden must inspect the act, not just closeReason.
      w.actor('lead');
      await new AsksRetentionDb(w.rig.store()).archive({ id });
      expect((await w.agenda.moveApprovals('f1', proposal.from, 0, id)).rejected).toBe(false);
      w.mark();
      await w.sweep();
      expect(w.moves).toEqual(['claude-b-wrapper']);
      expect(w.closed()).toBe(0);
    } finally {
      await w.rig.dispose();
    }
  });

  test('an owner Reject after a proposal records one quiet explanation per limit episode', async () => {
    const w = await world();
    try {
      w.unmark();
      await w.sweep();
      const id = w.ledger().sessions.f1?.proposed?.askId as AskRef;
      expect(id).toBeDefined();
      await w.owner.answer(id, { effect: 'reject' }, { requestId: 'owner-reject', by: 'host' });
      w.mark();
      const first = await w.sweep();
      expect(first.actions).toHaveLength(1);
      expect(first.actions[0]?.detail).toContain('your No on');
      expect((await w.sweep()).actions).toHaveLength(0);
      await w.sweep('running');
      expect((await w.sweep()).actions).toHaveLength(0);
      expect(w.moves).toEqual([]);
      expect(w.proposals).toHaveLength(1);
      expect(w.buzzes).toEqual([]);
      expect(w.closed()).toBe(0);
    } finally {
      await w.rig.dispose();
    }
  });

  test('an open approval becoming Reject does not repeat the explanation within the same limit episode', async () => {
    const w = await world();
    try {
      const id = await w.seed();
      expect((await w.sweep()).actions).toHaveLength(1);
      await w.owner.answer(id, { effect: 'reject' }, { requestId: 'reject-after-explained', by: 'host' });
      expect((await w.sweep()).actions).toHaveLength(0);
      expect(w.moves).toEqual([]);
      expect(w.buzzes).toEqual([]);
    } finally {
      await w.rig.dispose();
    }
  });

  test('an owner No still blocks automatic moves after an observed A → B → A return', async () => {
    const w = await world();
    try {
      const id = await w.seed();
      await w.owner.answer(id, { effect: 'reject' }, { requestId: 'reject', by: 'host' });
      await w.sweep();
      w.later(1);
      w.setAgent('claude-b-wrapper');
      await w.sweep('running');
      w.later(2);
      w.setAgent(proposal.from);
      await w.sweep();
      expect(w.moves).toEqual([]);
      expect(w.closed()).toBe(0);
    } finally {
      await w.rig.dispose();
    }
  });

  test('a return during the same hour preserves the owner No without opening a new question', async () => {
    const w = await world();
    try {
      w.unmark();
      await w.sweep();
      const id = w.ledger().sessions.f1?.proposed?.askId as AskRef;
      await w.owner.answer(id, { effect: 'reject' }, { requestId: 'old-reject', by: 'host' });
      w.later(1 / 1440);
      w.setAgent(proposal.to);
      await w.sweep('running');
      w.later(2 / 1440);
      w.setAgent(proposal.from);
      await w.sweep();
      expect(w.proposals).toHaveLength(1);
      expect(w.ledger().sessions.f1?.proposed?.askId).toBe(id);
      expect((await w.api.show(id))?.state).toBe('answered');
      expect((await w.api.find({ state: ['open'] })).rows).toHaveLength(0);
      expect(w.moves).toEqual([]);
      expect(w.closed()).toBe(0);
    } finally {
      await w.rig.dispose();
    }
  });
  test('a delayed A snapshot cannot erase the live B owner No', async () => {
    const w = await world();
    try {
      await w.sweep('running');
      w.later(1);
      w.setAgent(proposal.to);
      await w.sweep('running');
      const id = await w.seed({ ...proposal, from: proposal.to, to: proposal.from, episode: 'live-B' });
      await w.owner.answer(id, { effect: 'reject' }, { requestId: 'B-no', by: 'host' });
      await w.sweep();
      const stay = w.ledger().sessions.f1?.stay;
      w.later(2);
      await w.sweep('rate_limited', proposal.from);
      expect(w.ledger().sessions.f1?.stay).toEqual(stay);
      await w.sweep();
      expect(w.ledger().sessions.f1?.proposed?.askId).toBe(id);
      expect(w.moves).toEqual([]);
      expect(w.closed()).toBe(0);
    } finally {
      await w.rig.dispose();
    }
  });

  test('Approve on an old-stay card refuses after a new No and leaves the stale card open', async () => {
    const w = await world();
    try {
      const old = await w.seed();
      await w.sweep('running');
      w.later(1);
      w.setAgent(proposal.to);
      await w.sweep('running');
      w.later(2);
      w.setAgent(proposal.from);
      await w.sweep('running');
      const current = await w.seed({ ...proposal, episode: 'new-stay' });
      await w.owner.answer(current, { effect: 'reject' }, { requestId: 'current-no', by: 'host' });
      const refused = await w.owner
        .answer(old, { effect: 'approve' }, { requestId: 'stale-yes', by: 'host' })
        .catch(error => error);
      expect(refused).toBeInstanceOf(Error);
      expect(refused.message).toMatch(/stay|No/);
      expect((await w.api.show(old))?.state).toBe('open');
      expect(w.moves).toEqual([]);
      expect(w.closed()).toBe(0);
    } finally {
      await w.rig.dispose();
    }
  });

  test('the same real Asks raise is retried after a full-board refusal', async () => {
    const w = await world();
    try {
      w.unmark();
      w.refuseRaise(true);
      await w.sweep();
      const key = w.ledger().sessions.f1?.proposed?.raiseKey;
      expect(key).toBeDefined();
      expect((await w.api.find({ state: ['open'] })).rows).toHaveLength(0);
      w.later();
      w.refuseRaise(false);
      await w.sweep();
      expect(w.proposals.map(proposalKey)).toEqual([key, key]);
      expect((await w.api.find({ state: ['open'] })).rows).toHaveLength(1);
      expect(w.moves).toEqual([]);
    } finally {
      await w.rig.dispose();
    }
  });

  test('a crash before raising replays the exact persisted intent into real Asks', async () => {
    const w = await world();
    try {
      w.plantMemory({
        sessions: {
          f1: {
            moves: [],
            proposed: {
              at: new Date(START).toISOString(),
              trigger: 'verdict',
              from: proposal.from,
              raiseKey: proposalKey(proposal),
              because: 'stuck',
            },
          },
        },
      });
      w.later();
      await w.sweep();
      expect(w.proposals).toEqual([proposal]);
      expect((await w.api.find({ state: ['open'] })).rows).toHaveLength(1);
      expect(w.moves).toEqual([]);
    } finally {
      await w.rig.dispose();
    }
  });

  test('a reading that goes stale at the final facts read only raises a proposal', async () => {
    const w = await world();
    try {
      let reads = 0;
      w.beforeFacts(() => {
        if (++reads === 2) w.stale();
      });
      await w.sweep();
      expect(w.moves).toEqual([]);
      expect(w.proposals).toHaveLength(1);
      expect((await w.api.find({ state: ['open'] })).rows).toHaveLength(1);
    } finally {
      await w.rig.dispose();
    }
  });

  test('a manual move at the move port cannot switch the validated source pair', async () => {
    const w = await world();
    try {
      w.beforeMove(() => w.setAgent(proposal.to));
      const result = await w.sweep();
      expect(w.moves).toEqual([]);
      expect(result.actions[0]?.detail).toContain('validated source changed');
    } finally {
      await w.rig.dispose();
    }
  });

  describe('the owner’s Yes that waits for background jobs, over the real Asks queue', () => {
    const MINUTE = 60_000;
    const program: AgentJob = { pid: 4242, command: 'bun run dev' };
    const askedAbout = async (w: Awaited<ReturnType<typeof world>>) => {
      w.unmark();
      w.jobs([program]);
      await w.sweep();
      const [row] = (await w.api.find({ state: ['open'] })).rows;
      if (row === undefined) throw new Error('nothing was asked');
      return row.id;
    };

    test('an answered Yes waits with its ask CLOSED, then moves the ferret once when the jobs are gone', async () => {
      const w = await world();
      try {
        const id = await askedAbout(w);
        await w.owner.answer(id, { effect: 'approve' }, { requestId: 'yes', by: 'host' });
        expect((await w.api.show(id))?.state).not.toBe('open');
        expect(Object.keys(w.waitsFile().waits)).toEqual(['f1']);
        expect(w.moves).toEqual([]);
        w.clock(10 * MINUTE);
        await w.sweep();
        expect(w.moves).toEqual([]);
        w.jobs([]);
        w.clock(20 * MINUTE);
        await w.sweep();
        await w.sweep();
        expect(w.moves).toEqual(['claude-b-wrapper']);
        expect(w.waitsFile().waits).toEqual({});
        expect(w.proposals).toHaveLength(1);
        expect(w.closed()).toBe(0);
      } finally {
        await w.rig.dispose();
      }
    });

    test('a Yes ended as "limit over" and a limit that comes back in the same episode is a NEW open question, without the words about 60 minutes', async () => {
      const w = await world();
      try {
        const id = await askedAbout(w);
        await w.owner.answer(id, { effect: 'approve' }, { requestId: 'yes', by: 'host' });
        // The ferret reads "running" for five minutes and more: the limit is over, the Yes is ended
        w.clock(1 * MINUTE);
        await w.sweep('running');
        w.clock(7 * MINUTE);
        await w.sweep('running');
        expect(w.waitsFile().waits).toEqual({});
        expect(w.proposals).toHaveLength(1);
        // The same limit comes back in the same hour: the closed ask keeps its key, so the question has a new one
        w.clock(8 * MINUTE);
        await w.sweep('rate_limited');
        expect(w.proposals).toHaveLength(2);
        const open = (await w.api.find({ state: ['open'] })).rows;
        expect(open).toHaveLength(1);
        expect(open[0]?.id).not.toBe(id);
        expect(JSON.stringify(await w.api.show(open[0]!.id))).not.toContain('ran out after 60 minutes');
        expect(w.moves).toEqual([]);
      } finally {
        await w.rig.dispose();
      }
    });

    test('a Yes that ran out is asked about again as a NEW open question that says why, and the old one stays closed', async () => {
      const w = await world();
      try {
        const id = await askedAbout(w);
        await w.owner.answer(id, { effect: 'approve' }, { requestId: 'yes', by: 'host' });
        w.clock(61 * MINUTE);
        await w.sweep();
        expect(w.moves).toEqual([]);
        expect(w.waitsFile().waits).toEqual({});
        expect(w.proposals).toHaveLength(2);
        const open = (await w.api.find({ state: ['open'] })).rows;
        expect(open).toHaveLength(1);
        expect(open[0]?.id).not.toBe(id);
        expect(JSON.stringify(await w.api.show(open[0]!.id))).toContain('ran out after 60 minutes');
        expect((await w.api.show(id))?.state).not.toBe('open');
      } finally {
        await w.rig.dispose();
      }
    });
  });
});
