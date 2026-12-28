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
import { heldAskKey, loopsAskCardOf } from '../../contract/index.ts';
import { boardAdapter } from '../../daemon/lib/rounds/adapters.ts';
import { tripKey } from '../../daemon/lib/rounds/breaker.ts';
import { judgePassedOn } from '../../daemon/lib/rounds/judged.ts';
import { itemsRig } from '../support/items-rig.ts';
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

/** The Board's own key of the trip the helper below makes: the third round, the first run. */
const TRIP_KEY = 'loops.trip:F12:g1:3';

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
    expect(run.fakes.sent.find(each => each.sendId.endsWith(':pass'))?.message).toContain('The task is built.');
    const verdicts = await run.rounds.verdicts('F12', 1);
    expect(verdicts.length).toBeGreaterThan(0);
  });
});

describe('a breaker trip stalls the task and keeps it stalled', () => {
  test('the trip stalls the Board task, tells the lead, raises no Inbox item itself, and a second round start is refused', async () => {
    const { run, stage, world } = await composed();
    await trip(run);

    expect((await run.run())?.state).toBe('tripped');
    expect(await stage()).toBe('stalled');
    const hold = world.store.cards.get('F12' as never)?.work.ownerHold;
    expect(hold?.ask).toBe(TRIP_KEY);
    expect(run.fakes.sent.find(each => each.sendId.endsWith(':trip'))?.message).toContain(
      'the owner has one item (More rounds | New spec | Drop it)',
    );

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

describe('a loop that broke reaches the owner for every kind of task', () => {
  const KINDS = [
    ['F12', 'feature'],
    ['B12', 'bug'],
    ['I12', 'infra'],
    ['C12', 'chore'],
  ] as const;
  for (const [id, kind] of KINDS)
    test(`${id}: from the trip to the item to the owner's answer`, async () => {
      const { adapter, world } = await composed({ id, kind });
      const ask = tripKey(id, 1, 2);
      expect(await adapter.stage(id, { stage: 'stalled', words: 'Two rounds did not finish.', ask })).toEqual({
        moved: true,
      });

      const { items, itemsList, told, world: played } = itemsRig();
      const look = async () => {
        const hold = await adapter.hold(id);
        if (hold !== undefined) played.holds.set(id, hold);
        await items.reconcile();
      };
      played.tripped = [{ task: id, generation: 1, lead: 'fy-lead' }];
      played.leads.set(id, 'fy-lead');
      await look();
      const [item] = itemsList();
      expect(item).toMatchObject({ key: heldAskKey(id, 1, 2), state: 'open' });
      const card = loopsAskCardOf(item?.key);
      if (card?.kind !== 'held') throw new Error('the item draws no buttons');

      await world.work.hold(id as never, { ask: card.hold, choice: 'more-rounds' }, { kind: 'owner' });
      await look();
      expect(world.store.cards.get(id as never)?.work).toMatchObject({ stage: 'work' });
      expect(itemsList().map(each => each.state)).toEqual(['answered']);
      expect(told.map(each => each.ferret)).toEqual(['fy-lead']);
    });

  test('a trip the board cannot read is refused in words, never with the schema of it', async () => {
    const { adapter } = await composed();
    const refused = await adapter.stage('F12', { stage: 'stalled', words: 'same needs', ask: 'loops.trip:X12:g1:2' });
    expect(refused).toEqual({ moved: false, reason: 'the board cannot read the trip: it does not know this ask' });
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
    expect(world.store.cards.get('F12' as never)?.work.ownerHold?.ask).toBe(TRIP_KEY);
  });

  test('a lead who could not be told while the owner resumed the task does not see the task stalled again', async () => {
    let lost = true;
    const { run, stage, world } = await composed({}, (fakes, held) => {
      const real = fakes.wake;
      fakes.wake = {
        send: async (ferret, sendId, message) => {
          if (!lost) return await real.send(ferret, sendId, message);
          lost = false;
          // the Board was moved and the hold put on, the owner chose "more rounds" and freed the task, and then the send failed
          await held.work.move('F12' as never, { stage: 'work', reason: 'owner: more rounds' }, OWNER);
          return false;
        },
      };
    });
    await trip(run);
    await run.ticks(3);

    expect(lost).toBe(false);
    expect(await stage()).toBe('work');
    expect(world.store.cards.get('F12' as never)?.work.ownerHold).toBeUndefined();
    // Two moves, never three: the trip stalled it once, the owner freed it, and the late delivery did not stall it again.
    const moves = world.store.cards.get('F12' as never)?.history.filter(event => event.type === 'staged') ?? [];
    expect(moves.map(event => ('to' in event ? event.to : undefined))).toEqual(['stalled', 'work']);
    // R2-1b: the owner had already answered (the hold is gone) when the lead came back, so "wait for his answer" is no longer told.
    expect(run.fakes.sent.filter(each => each.sendId.endsWith(':trip'))).toHaveLength(0);
  });

  test('a trip refused after the task reached Built tells the lead the Board refusal, and no hold is claimed', async () => {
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
    const told = run.fakes.sent.find(each => each.sendId.endsWith(':trip'))?.message;
    expect(told).toContain('F12 was NOT moved to stalled');
    expect(told).not.toContain('held for the owner');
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
