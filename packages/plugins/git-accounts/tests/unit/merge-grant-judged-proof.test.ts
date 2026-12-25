/**
 * THE MERGE PROOF READS ONLY THE JUDGE'S PASS (Work e2e review, blocker 1). The real Board Work service, the real round runner and the
 * real merge-proof reader: a task that is Built on the Board without the judge's pass proves nothing for a merge, and a judged pass does.
 */
import { describe, expect, test } from 'bun:test';
import { workSpecOf } from '../../../board/contract/index.ts';
import { boardTask, NOW } from '../../../board/tests/support/board.ts';
import { roundWork, workWorld } from '../../../board/tests/support/work.ts';
import { triage } from '../../../board/tests/unit/work/fixtures.ts';
import { boardAdapter } from '../../../loops/daemon/lib/rounds/adapters.ts';
import { judgePassedOn } from '../../../loops/daemon/lib/rounds/judged.ts';
import { HEAD_A, SPEC } from '../../../loops/tests/support/rounds-facts.ts';
import { review, rig, toReviewing } from '../../../loops/tests/support/rounds-rig.ts';
import { mergeGrantFacts } from '../../daemon/lib/merge-grant/facts.ts';
import { reviewProof } from '../../daemon/lib/merge-grant/review-proof.ts';

const url = 'https://github.com/o/r/pull/12';

async function composed() {
  const task = boardTask({
    id: 'F12',
    owner: 'fy-lead',
    assignee: 'fy-lead',
    links: {
      prs: [
        {
          url,
          number: 12,
          repo: 'o/r',
          state: 'open',
          draft: false,
          checks: 'passing',
          checksRevision: HEAD_A,
          mergedAt: null,
          mergeSha: null,
          polledAt: NOW,
          releasedIn: null,
        },
      ],
      branch: null,
      commits: [],
      docs: [],
    },
    work: {
      kind: 'make',
      stage: 'work',
      triage: triage({ size: 'small' }),
      spec: workSpecOf({ version: 1, markdown: SPEC, approved: { via: 'owner', at: NOW, by: 'owner' } }),
    },
  });
  const world = workWorld([task]);
  const port = {
    mergeGate: async (pr: string) => world.board.mergeGate(pr),
    card: async (id: string) => (await world.board.card(id as never)).card,
    act: async (ferret: string, id: string, action: never) => ({
      ok: true,
      value: (await world.board.act(id as never, action, { kind: 'ferret', ferret })).card,
    }),
    work: roundWork(world),
  };
  const run = await rig(undefined, fakes => {
    fakes.board = boardAdapter(() => port as never);
  });
  const judgePassed = judgePassedOn({ runs: run.runs, rounds: run.rounds, board: run.fakes.board, ledger: run.ledger, ci: run.fakes.ci });
  const proof = async () =>
    await reviewProof(
      mergeGrantFacts({ board: () => port as never, loops: () => ({ judgePassed }), asks: () => undefined }),
      {
        ferret: 'fy-lead',
        number: 12,
        repo: 'o/r',
        headSha: HEAD_A,
        base: 'main',
      },
    );
  return { run, world, proof };
}

describe("the merge proof is the judge's pass and nothing else", () => {
  test('a judged pass on this head is proof', async () => {
    const { run, proof } = await composed();
    run.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    await review(run, await toReviewing(run, HEAD_A), 1, HEAD_A, 'ready');
    await run.ticks(4);

    expect((await run.run())?.state).toBe('passed');
    expect(await proof()).toEqual({ passed: true });
  });

  test('a Board-only Built with zero verdicts ends the run as completed from outside and proves nothing', async () => {
    const { run, world, proof } = await composed();
    await toReviewing(run, HEAD_A);
    expect(await run.rounds.verdicts('F12', 1)).toEqual([]);

    await world.work.move(
      'F12' as never,
      { stage: 'built', reason: 'recorded by lead' },
      { kind: 'ferret', ferret: 'fy-lead' },
    );
    await run.ticks(2);

    expect((await run.run())?.state).toBe('completed');
    expect(await proof()).toMatchObject({ passed: false });
  });
});
