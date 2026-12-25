/**
 * THE ROUND OUTCOME OVER THE REAL BOARD (Work e2e review, blockers 1 and 4): the runner, the real `boardAdapter` and Board's own
 * Work service, with only the ferrets, CI and the clock standing in. A judged pass builds the task by the Board's stage rules, and a
 * breaker trip stalls it under a hold a free slot or a new round start does not clear.
 */
import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import { LoopRunMembershipSchema } from '@ferretry/core-ferrets/contract';
import { ApiError } from '@ferretry/kernel/contract';
import { workSpecOf } from '../../../board/contract/index.ts';
import { boardTask, NOW } from '../../../board/tests/support/board.ts';
import { roundWork, workWorld } from '../../../board/tests/support/work.ts';
import { triage } from '../../../board/tests/unit/work/fixtures.ts';
import { heldAskKey, loopsAskCardOf } from '../../contract/index.ts';
import { moneyItems } from '../../daemon/lib/items/money-items.ts';
import { boardAdapter } from '../../daemon/lib/rounds/adapters.ts';
import { tripKey } from '../../daemon/lib/rounds/breaker.ts';
import { judgePassedOn } from '../../daemon/lib/rounds/judged.ts';
import { moneyRecovery } from '../../daemon/lib/rounds/money-recovery.ts';
import { itemsRig } from '../support/items-rig.ts';
import { moneyWorld } from '../support/money-world.ts';
import { HEAD_A, HEAD_B, HEAD_C, SPEC } from '../support/rounds-facts.ts';
import { CONFIG, NEED, review, rig, toReviewing } from '../support/rounds-rig.ts';

type Setup = (
  fakes: Parameters<NonNullable<Parameters<typeof rig>[1]>>[0],
  world: ReturnType<typeof workWorld>,
  adapter: ReturnType<typeof boardAdapter>,
) => void;

/** A task at work under an approved spec, led by `fy-lead`: F12 unless told otherwise. */
const taskAtWork = (over: object = {}) =>
  boardTask({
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

/** The real Board over these tasks, as Loops reaches it. */
function boardOver(tasks: Parameters<typeof workWorld>[0]) {
  const world = workWorld(tasks);
  const port = {
    card: async (id: string) => (await world.board.card(id as never)).card,
    act: async (ferret: string, id: string, action: never) => ({
      ok: true,
      value: (await world.board.act(id as never, action, { kind: 'ferret', ferret })).card,
    }),
    work: roundWork(world),
  };
  return { world, adapter: boardAdapter(() => port as never) };
}

async function composed(over: object = {}, setup?: Setup) {
  const { world, adapter } = boardOver([taskAtWork(over)]);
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
    expect(run.fakes.sent.find(each => each.sendId.endsWith(':pass'))?.message).toContain('is moved to built');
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
      'one item on his agenda with three choices (More rounds | New spec | Drop it)',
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
    expect(run.fakes.sent.filter(each => each.sendId.endsWith(':trip'))).toHaveLength(1);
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

/** A loop at work on `id`, with one ferret that has spent $3.10 of the $3.00 of its run: the real money watch and runner over the real Board. */
async function overItsLimit(id: string, kind: string) {
  const { world, adapter: board } = boardOver([taskAtWork(), taskAtWork({ id, kind })]);
  const w = await moneyWorld();
  // The runner and the money watch hold this object: from here on it is the real Board that answers them.
  Object.assign(w.r.fakes.board, board);
  w.deps.facts = async (task: string) => await board.facts(task);
  const at = w.r.fakes.now;
  await w.r.runs.start('fy-lead', 'start-2', { task: id, project: 'unfiled', lead: 'fy-lead', config: CONFIG, at });
  const run = await w.r.runs.get(id);
  if (run === undefined) throw new Error('no run');
  await w.add('builder', 0.5);
  const seat = w.records.get('builder');
  const spend = w.spends.get('builder');
  if (seat === undefined || spend === undefined || !('cost' in spend)) throw new Error('no ferret');
  w.records.set('b12', {
    ...seat,
    id: 'b12' as never,
    loopRun: LoopRunMembershipSchema.parse({ task: id, generation: run.generation }),
  });
  w.spends.set('b12', { ...spend, cost: { usdMicros: 3_100_000, unpricedCalls: 0 } });
  await w.store.admit({
    id: 'b12',
    task: id,
    generation: run.generation,
    project: run.project,
    startedAt: at,
    endedAt: null,
    live: true,
  });
  return { w, world, board, run };
}

describe.each([
  ['F13', 'feature'],
  ['B12', 'bug'],
  ['I12', 'infra'],
  ['C7', 'chore'],
] as const)('the money limit of one run, on %s (%s)', (id, kind) => {
  test('at $3.10 of $3.00: stopped, held on the Board, one money item, a card with Go on, and Go on works', async () => {
    const { w, world, board, run } = await overItsLimit(id, kind);
    await w.money.tick();
    await w.r.ticks(1);
    await w.money.tick();

    expect(w.stopped).toEqual(['b12']);
    const [stop, ...more] = await w.store.stops();
    if (stop === undefined) throw new Error('no stop');
    expect(more).toHaveLength(0);
    expect(stop.runs.map(each => each.task)).toEqual([id]);
    expect((await w.r.runs.get(id))?.state).toBe('tripped');
    const held = await board.hold(id);
    expect(held?.stage).toBe('stalled');
    expect(held?.hold?.ask).toStartWith(`loops.trip:${id}:g${String(run.generation)}:`);

    // The money item, through the check of ids and words of the real Asks.
    const asks = new StubAsksV2Store().view('loops');
    const refused: string[] = [];
    await moneyItems({
      asks: () => asks,
      displayZone: () => 'America/Los_Angeles',
      recoveryPending: async () => true,
      warn: (_what, detail) => void refused.push(detail.error ?? ''),
    }).reconcile([stop]);
    expect(refused).toEqual([]);
    expect((await asks.find({ state: ['open'] })).rows).toHaveLength(1);

    // The stopped-loop item, with its buttons.
    const r = itemsRig();
    r.world.tripped = [{ task: id, generation: run.generation, lead: 'fy-lead' }];
    r.world.leads.set(id, 'fy-lead');
    if (held !== undefined) r.world.holds.set(id, held);
    await r.items.reconcile();
    const round = Number(held?.hold?.ask.split(':').at(-1));
    expect(r.raised.map(each => each.key)).toEqual([heldAskKey(id, run.generation, round)]);
    expect(loopsAskCardOf(r.raised[0]?.key)).toMatchObject({ kind: 'held', task: id, hold: held?.hold?.ask });

    // The card behind the money item offers Go on; pressing it releases the money hold, and the Board takes the owner's answer.
    const recovery = moneyRecovery({ money: w.money, store: w.store, runs: w.r.runs, ferrets: w.ferrets, board });
    const shown = (await recovery.read(stop.key)).runs[0];
    expect(shown).toMatchObject({ task: id, state: 'held', continuation: { kind: 'hold', ask: held?.hold?.ask } });
    expect(shown?.money?.allowAvailable).toBe(true);
    await w.money.allow(id, await w.money.snapshot(id));
    expect((await w.store.run(id, run.generation))?.stopKey).toBeNull();
    await world.work.hold(id as never, { ask: held?.hold?.ask ?? '', choice: 'more-rounds' }, { kind: 'owner' });
    expect((await board.hold(id))?.stage).toBe('work');
  });
});
