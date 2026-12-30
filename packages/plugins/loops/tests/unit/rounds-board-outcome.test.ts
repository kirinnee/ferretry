/**
 * THE ROUND OUTCOME OVER THE REAL BOARD (Work e2e review, blockers 1 and 4): the runner, the real `boardAdapter` and Board's own
 * Work service, with only the ferrets, CI and the clock standing in. A judged pass and a stop move no task: the lead hears
 * both, and moves it itself.
 */
import { describe, expect, test } from 'bun:test';
import { workSpecOf } from '../../../board/contract/index.ts';
import { boardTask, NOW } from '../../../board/tests/support/board.ts';
import { roundWork, workWorld } from '../../../board/tests/support/work.ts';
import { triage } from '../../../board/tests/unit/work/fixtures.ts';
import { boardAdapter } from '../../daemon/lib/rounds/adapters.ts';
import { judgePassedOn } from '../../daemon/lib/rounds/judged.ts';
import { HEAD_A, HEAD_B, HEAD_C, SPEC } from '../support/rounds-facts.ts';
import { CONFIG, NEED, review, rig, toReviewing } from '../support/rounds-rig.ts';

async function composed(over: object = {}) {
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
  });
  const stage = async () => (await world.board.card('F12' as never)).card.work.stage;
  return { run, world, stage };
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

describe('the end of a loop moves no task on the real Board', () => {
  test('a pass leaves the task at work and its lead hears it with the command that moves it; the lead’s own move is taken', async () => {
    const { run, stage, world } = await composed();
    run.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    await review(run, await toReviewing(run, HEAD_A), 1, HEAD_A, 'ready');
    await run.ticks(4);

    expect((await run.run())?.state).toBe('passed');
    expect(run.fakes.warnings.filter(message => message.includes('could not be delivered'))).toEqual([]);
    expect(await stage()).toBe('work');
    const told = run.fakes.sent.filter(each => each.sendId.endsWith(':pass'));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ ferret: 'fy-lead' });
    expect(told[0]?.message).toContain('Next: fy task stage F12 built.');

    await world.work.move(
      'F12' as never,
      { stage: 'built', reason: 'the rounds passed' },
      { kind: 'ferret', ferret: 'fy-lead' },
    );
    expect(await stage()).toBe('built');
  });

  test('a stop leaves the task at work, held for nobody, and its lead hears it once', async () => {
    const { run, stage, world } = await composed();
    await trip(run);
    await run.ticks(3);

    expect((await run.run())?.state).toBe('tripped');
    expect(await stage()).toBe('work');
    expect(world.store.cards.get('F12' as never)?.work.ownerHold).toBeUndefined();
    const told = run.fakes.sent.filter(each => each.sendId.endsWith(':trip'));
    expect(told).toHaveLength(1);
    expect(told[0]).toMatchObject({ ferret: 'fy-lead' });
    expect(told[0]?.message).toContain('The task stays where it is and nobody was asked');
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
