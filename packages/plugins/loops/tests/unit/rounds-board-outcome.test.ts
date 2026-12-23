/**
 * THE ROUND OUTCOME OVER THE REAL BOARD (Work e2e review, blockers 1 and 4): the runner, the real `boardAdapter` and Board's own
 * Work service, with only the ferrets, CI and the clock standing in. A judged pass builds the task by the Board's stage rules, and a
 * breaker trip stalls it under a hold a free slot or a new round start does not clear.
 */
import { describe, expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { workSpecOf } from '../../../board/contract/index.ts';
import { boardTask, NOW } from '../../../board/tests/support/board.ts';
import { roundWork, workWorld } from '../../../board/tests/support/work.ts';
import { triage } from '../../../board/tests/unit/work/fixtures.ts';
import { boardAdapter } from '../../daemon/lib/rounds/adapters.ts';
import { judgePassedOn } from '../../daemon/lib/rounds/judged.ts';
import { HEAD_A, HEAD_B, HEAD_C, SPEC } from '../support/rounds-facts.ts';
import { CONFIG, NEED, review, rig, toReviewing } from '../support/rounds-rig.ts';

type Setup = (
  fakes: Parameters<NonNullable<Parameters<typeof rig>[1]>>[0],
  world: ReturnType<typeof workWorld>,
  adapter: ReturnType<typeof boardAdapter>,
) => void;

async function composed(over: object = {}, setup?: Setup) {
  const task = boardTask({
    id: 'F12',
    owner: 'fy-lead',
    assignee: 'fy-lead',
    work: {
      kind: 'make',
      stage: 'work',
      triage: triage({ size: 'small' }),
      spec: workSpecOf({ version: 1, markdown: SPEC, approved: { via: 'owner', at: NOW, by: 'owner' } }),
    },
    ...over,
  });
  const world = workWorld([task]);
  const port = {
    card: async (id: string) => (await world.board.card(id as never)).card,
    act: async (ferret: string, id: string, action: never) => ({
      ok: true,
      value: (await world.board.act(id as never, action, { kind: 'ferret', ferret })).card,
    }),
    work: roundWork(world),
  };
  const adapter = boardAdapter(() => port as never);
  const run = await rig(CONFIG, fakes => {
    fakes.board = adapter;
    setup?.(fakes, world, adapter);
  });
  const stage = async () => (await world.board.card('F12' as never)).card.work.stage;
  return { run, world, stage, adapter };
}

const trip = async (run: Awaited<ReturnType<typeof composed>>['run']) => {
  for (const [index, head] of [HEAD_A, HEAD_B, HEAD_C].entries()) {
    const round = index + 1;
    run.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: head, status: 'pass' }] };
    const reviewer = await toReviewing(run, head, round);
    await review(run, reviewer, round, head, 'blocked', [round === 1 ? NEED : { ...NEED, issue: 'iss-1' }]);
    await run.ticks(2);
  }
  await run.ticks(2);
};

describe('a judged pass builds the task on the real Board', () => {
  test('a pass moves the Board task from work to built, and the lead is told it moved', async () => {
    const { run, stage } = await composed();
    run.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    await review(run, await toReviewing(run, HEAD_A), 1, HEAD_A, 'ready');
    await run.ticks(4);

    expect((await run.run())?.state).toBe('passed');
    expect(run.fakes.warnings.filter(message => message.includes('could not be delivered'))).toEqual([]);
    expect(await stage()).toBe('built');
    expect(run.fakes.sent.find(each => each.sendId.endsWith(':pass'))?.message).toContain('is moved to built');
    const verdicts = await run.rounds.verdicts('F12', 1);
    expect(verdicts.length).toBeGreaterThan(0);
  });
});

describe('a breaker trip stalls the task and keeps it stalled', () => {
  test('the trip stalls the Board task, raises ONE Inbox item and a second round start is refused', async () => {
    const { run, stage, world } = await composed();
    await trip(run);

    expect((await run.run())?.state).toBe('tripped');
    expect(run.fakes.asked.size).toBe(1);
    expect(await stage()).toBe('stalled');
    const hold = world.store.cards.get('F12' as never)?.work.ownerHold;
    expect(hold?.ask).toBe([...run.fakes.asked.keys()][0]);

    // a start of rounds again is refused until the owner's disposition: the task is not at work
    const request = { folder: '/work/lead', runtimes: CONFIG.runtimes, repo: CONFIG.repo, branch: CONFIG.branch };
    let refused: unknown;
    try {
      await run.service().start({ kind: 'ferret', ferret: 'fy-lead' }, 'start-again', 'F12', request as never);
    } catch (error) {
      refused = error;
    }
    expect(refused).toBeInstanceOf(ApiError);
    expect(String((refused as ApiError).message)).toContain('stalled');
  });

  test('the Board answers a repeated trip with already, so a retried outbox row writes nothing twice', async () => {
    const { adapter, world } = await composed();
    const words = { stage: 'stalled' as const, words: 'same needs', ask: 'loops.trip:F12:g1:3' };
    expect(await adapter.stage('F12', words)).toEqual({ moved: true });
    expect(await adapter.stage('F12', words)).toEqual({ moved: true });
    expect(world.store.cards.get('F12' as never)?.history.filter(event => event.type === 'staged')).toHaveLength(1);
  });
});

describe('a breaker trip is applied to the Board once, whatever is delivered again', () => {
  const OWNER = { kind: 'owner' } as const;

  test('a task that is stalled for capacity when the trip is told still gets the owner hold for it', async () => {
    const { run, stage, world } = await composed({}, (fakes, held, adapter) => {
      fakes.board = {
        ...adapter,
        // the planner stalls the task for capacity after the breaker decided and before its Board write
        stage: async (task, trip) => {
          await held.work.move('F12' as never, { stage: 'stalled', reason: 'capacity' }, OWNER);
          return await adapter.stage(task, trip);
        },
      };
    });
    await trip(run);

    expect((await run.run())?.state).toBe('tripped');
    expect(await stage()).toBe('stalled');
    expect(world.store.cards.get('F12' as never)?.work.ownerHold?.ask).toBe([...run.fakes.asked.keys()][0]);
  });

  test('an Inbox answer lost after the owner resumed the task does not stall it again', async () => {
    let lost = true;
    const { run, stage, world } = await composed({}, (fakes, held) => {
      fakes.inbox = {
        raise: async ask => {
          fakes.asked.set(ask.key, ask);
          if (!lost) return;
          lost = false;
          // the Inbox saved the item, the owner chose "more rounds" and freed the task, and then the response was lost
          await held.work.move('F12' as never, { stage: 'work', reason: 'owner: more rounds' }, OWNER);
          throw new Error('the Inbox answer was lost');
        },
      };
    });
    await trip(run);
    await run.ticks(3);

    expect(lost).toBe(false);
    expect(await stage()).toBe('work');
    expect(world.store.cards.get('F12' as never)?.work.ownerHold).toBeUndefined();
    expect(run.fakes.asked.size).toBe(1);
    expect(run.fakes.warnings.filter(message => message.includes('could not be delivered'))).toHaveLength(1);
  });

  test('a trip refused after the task reached Built tells the Inbox the Board refusal without a stalled command', async () => {
    const { run, stage } = await composed({}, (fakes, held, adapter) => {
      fakes.board = {
        ...adapter,
        stage: async (task, words) => {
          await held.work.move('F12' as never, { stage: 'built', reason: 'lead built first' }, OWNER);
          return await adapter.stage(task, words);
        },
      };
    });
    await trip(run);
    expect(await stage()).toBe('built');
    const ask = [...run.fakes.asked.values()][0];
    expect(ask?.why).not.toContain('fy task stage');
    expect(ask?.context).not.toContain('The task is stalled');
    expect(ask?.context).toContain('at built');
    expect(run.fakes.asked.size).toBe(1);
  });

  test('the trip tells the owner how to free the task, with the real task id', async () => {
    const { run } = await composed();
    await trip(run);

    const ask = [...run.fakes.asked.values()][0];
    expect(ask?.context).toContain('run `fy task stage F12 work`');
  });
});

describe('the judge records the pass; a Board move does not', () => {
  test('a Board-only Built with zero verdicts ends the run as completed, and the judge proof is no', async () => {
    const { run, world, stage } = await composed({ links: { prs: [], branch: null, commits: [], docs: [] } });
    await toReviewing(run, HEAD_A);
    expect((await run.round())?.state).toBe('reviewing');
    expect(await run.rounds.verdicts('F12', 1)).toEqual([]);

    await world.work.move(
      'F12' as never,
      { stage: 'built', reason: 'recorded by lead' },
      { kind: 'ferret', ferret: 'fy-lead' },
    );
    expect(await stage()).toBe('built');
    await run.ticks(2);

    expect((await run.run())?.state).toBe('completed');
    const judged = judgePassedOn({ runs: run.runs, rounds: run.rounds, board: run.fakes.board, ledger: run.ledger });
    expect(await judged('F12', HEAD_A)).toBe(false);
  });

  test('a judged pass is proof for exactly that head', async () => {
    const { run } = await composed();
    run.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    await review(run, await toReviewing(run, HEAD_A), 1, HEAD_A, 'ready');
    await run.ticks(4);

    const judged = judgePassedOn({ runs: run.runs, rounds: run.rounds, board: run.fakes.board, ledger: run.ledger });
    expect(await judged('F12', HEAD_A)).toBe(true);
    expect(await judged('F12', HEAD_B)).toBe(false);
  });
});
