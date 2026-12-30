import { afterEach, describe, expect, test } from 'bun:test';
import { asksRig } from '../../../../core/asks/tests/support/daemon/asks-db-rig.ts';
import { AsksWardenAgenda, NoticeEntries } from '../../daemon/asks.ts';
import { WardenAutoMoveService } from '../../daemon/lib/auto-move-service.ts';
import type { AutoMoveMemory } from '../../daemon/lib/auto-move.ts';
import { askedInTheHour, proposalWords } from '../../daemon/lib/move-proposal.ts';
import { DEFAULT_WARDEN_CONFIG } from '../../daemon/lib/protocol.ts';
import type { WardenSessionView } from '../../daemon/lib/types.ts';
import { credential, facts, runtime, tool } from '../support/pack.ts';

/**
 * A LOGIN NOBODY ANSWERED FOR, over the real store of Asks: in the hour after the notice the Warden asks, and the question says itself that it goes on
 * without an answer; after the hour the question goes and the ferret moves. A No counts, also one given while the question is taken back.
 */
const START = Date.parse('2026-12-30T08:00:00.000Z');
const MINUTE = 60_000;
const config = {
  ...DEFAULT_WARDEN_CONFIG,
  autoMove: { ...DEFAULT_WARDEN_CONFIG.autoMove, enabled: true, when: ['rate_limited' as const] },
};

interface World {
  readonly rig: Awaited<ReturnType<typeof asksRig>>;
}
const open: World[] = [];
afterEach(async () => {
  for (const world of open.splice(0)) await world.rig.dispose();
});

const world = async (over: { from?: number; off?: boolean } = {}) => {
  let now = START;
  const rig = await asksRig({ now: () => new Date(now).toISOString() });
  open.push({ rig });
  const api = rig.service().view('warden');
  const agenda = new AsksWardenAgenda(api, new NoticeEntries());
  const held = {
    from: over.from,
    ledger: { sessions: {} } as AutoMoveMemory,
    agent: 'claude-a-wrapper',
    readAt: undefined as number | undefined,
    beforeClose: undefined as (() => Promise<unknown>) | undefined,
  };
  const moves: string[] = [];
  const mover = new WardenAutoMoveService({
    facts: async () =>
      facts({
        now: new Date(now).toISOString(),
        ...(held.from === undefined ? {} : { movesFrom: held.from }),
        runtimes: [runtime('claude-a'), runtime('claude-b')],
        tools: [tool('claude', true)],
        credentials: ['claude-a-login', 'claude-b-login'].map(id =>
          credential(id, {
            ...(over.off === true
              ? {}
              : held.from !== undefined && now >= held.from
                ? { allowAutoMove: true as const }
                : { movesLater: true as const }),
            usage: {
              fiveHour: { usedPercent: 10 },
              weekly: {},
              ...(held.readAt === undefined ? {} : { at: new Date(held.readAt).toISOString() }),
            },
          }),
        ),
      }),
    launchOf: async () => ({ model: 'exact-model' }),
    agentOf: async () => held.agent,
    ownerHold: async () => undefined,
    blockingJobs: async () => [],
    stopJobs: async () => ({ stopped: [], survivors: [] }),
    move: async (_id, request) => {
      moves.push(request.agent);
      held.agent = request.agent;
    },
    resume: async () => {},
    ledger: {
      read: async () => held.ledger,
      write: async memory => {
        held.ledger = memory;
      },
    },
    approvals: async (...args) => await agenda.moveApprovals(...args),
    withdraw: async (...args) => {
      await held.beforeClose?.();
      await agenda.withdrawMove(...args);
    },
    propose: async (next, _because, reading, standing, ranOut, why) => {
      await agenda.proposeMove(next, proposalWords(next, 'Maple', 'limit', reading, standing, ranOut, why));
      return 'raised';
    },
    notifyOwner: async () => {},
    emit: async () => {},
    journal: { record: () => {} },
  });
  const questions = async (state: 'open' | 'dismissed' | 'answered' = 'open') => {
    const rows = (await api.find({ type: ['permission'], state: [state] })).rows;
    return await Promise.all(rows.map(async row => await api.show(row.id)));
  };
  return {
    ...{ held, moves, questions },
    say: async (effect: 'reject' | 'approve') => {
      const [question] = await questions();
      if (question === undefined) throw new Error('nothing is asked');
      await rig
        .service()
        .view('agenda')
        .answer(question.id, { effect }, { requestId: `said-${effect}`, by: 'host' });
    },
    later: (minutes: number) => {
      now += minutes * MINUTE;
    },
    look: async () => {
      await mover.run({
        config,
        nowMs: now,
        fleet: [
          {
            config: { id: 'f1', mode: 'auto', agent: held.agent, harness: 'claude', model: 'exact-model' },
            state: { status: 'rate_limited' },
            hasLiveMonitor: true,
          } as WardenSessionView,
        ],
      });
    },
  };
};

describe('a ferret at its limit, on a login nobody answered for', () => {
  test('is asked about while the hour runs, and moves by itself after it: the question goes first', async () => {
    const w = await world({ from: START + 60 * MINUTE });
    await w.look();
    const [question, ...more] = await w.questions();
    expect(more).toEqual([]);
    expect(askedInTheHour(question?.raiseKey)).toBe(true);
    expect(question?.context).toContain(
      'Automatic moves begin Dec 30, 1:00 AM PST. Without an answer the Warden decides',
    );
    w.later(59);
    await w.look();
    expect([w.moves, (await w.questions()).length]).toEqual([[], 1]);
    w.later(1);
    await w.look();
    expect(w.moves).toEqual(['claude-b-wrapper']);
    expect(await w.questions()).toEqual([]);
    expect((await w.questions('dismissed')).map(each => each?.id)).toEqual([question?.id]);
  });

  test('is asked about for as long as the notice does not stand, however long that is', async () => {
    const w = await world();
    await w.look();
    w.later(300);
    await w.look();
    expect([w.moves, (await w.questions()).length]).toEqual([[], 1]);
    expect((await w.questions())[0]?.context).toContain('begin one hour after the notice about them');
    // The notice stands at last: an hour after it the ferret goes.
    w.held.from = START + 300 * MINUTE;
    await w.look();
    expect(w.moves).toEqual(['claude-b-wrapper']);
  });

  test('stays where it is when he said No in the hour, and when the No comes in the very moment the question is taken back', async () => {
    const early = await world({ from: START + 60 * MINUTE });
    await early.look();
    await early.say('reject');
    early.later(70);
    await early.look();
    early.later(70);
    await early.look();
    expect(early.moves).toEqual([]);

    const late = await world({ from: START + 60 * MINUTE });
    await late.look();
    late.later(70);
    late.held.beforeClose = async () => {
      late.held.beforeClose = undefined;
      await late.say('reject');
    };
    await late.look();
    late.later(70);
    await late.look();
    expect(late.moves).toEqual([]);
    expect((await late.questions('answered')).length).toBe(1);
  });

  test('is asked again, under a question of its own, when the hour is over and the other login has no fresh number', async () => {
    const w = await world({ from: START + 60 * MINUTE });
    await w.look();
    const [first] = await w.questions();
    w.held.readAt = START - 600 * MINUTE;
    w.later(61);
    await w.look();
    const [second, ...more] = await w.questions();
    expect([w.moves, more]).toEqual([[], []]);
    expect(second?.id).not.toBe(first?.id);
    expect(askedInTheHour(second?.raiseKey)).toBe(false);
    expect(second?.context).toContain('no fresh usage reading, so the Warden needs your approval');
    // The number comes: that question goes by itself too, and the ferret with it.
    w.held.readAt = undefined;
    w.later(1);
    await w.look();
    expect([w.moves, await w.questions()]).toEqual([['claude-b-wrapper'], []]);
    expect((await w.questions('dismissed')).map(each => each?.id)).toContain(second?.id);
  });

  test('stays where it is when he said No to the question about the missing number, though the number comes', async () => {
    const w = await world({ from: START });
    w.held.readAt = START - 600 * MINUTE;
    await w.look();
    expect((await w.questions())[0]?.context).toContain('If that is known before you answer, it decides by itself.');
    await w.say('reject');
    w.held.readAt = undefined;
    w.later(10);
    await w.look();
    expect(w.moves).toEqual([]);
  });

  test('a question about a login that was taken out is never taken back', async () => {
    const w = await world({ from: START + 60 * MINUTE, off: true });
    await w.look();
    const [question] = await w.questions();
    expect(askedInTheHour(question?.raiseKey)).toBe(false);
    expect(question?.context).toContain('here one has it off');
    w.later(300);
    await w.look();
    expect([w.moves, (await w.questions()).map(each => each?.id)]).toEqual([[], [question?.id]]);
  });
});
