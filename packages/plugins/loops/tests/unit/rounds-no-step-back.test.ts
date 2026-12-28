import { describe, expect, test } from 'bun:test';
import { HEAD_A, HEAD_B, HEAD_C } from '../support/rounds-facts.ts';
import { NEED, type Rig, review, rig, toReviewing } from '../support/rounds-rig.ts';

const green = (r: Rig, sha: string): void => {
  r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha, status: 'pass' }] };
};

/** One CHANGES round: the reviewer closes the need before it and raises ONE new need in `file`; the round is judged. */
async function changes(r: Rig, n: number, head: string, file: string, fixed?: string): Promise<void> {
  green(r, head);
  const reviewer = await toReviewing(r, head, n);
  await review(
    r,
    reviewer,
    n,
    head,
    'blocked',
    [{ ...NEED, file, text: `a problem in ${file}` }],
    fixed === undefined ? [] : [{ finding: fixed, outcome: 'resolved' }],
  );
  await r.ticks(2);
}

describe('the loop no longer steps back and nobody is asked for a design review', () => {
  test('a 3rd CHANGES verdict in a new code path is an ordinary fix round, and no design reviewer starts', async () => {
    const r = await rig();
    await changes(r, 1, HEAD_A, 'src/a.ts');
    await changes(r, 2, HEAD_B, 'src/b.ts', 'fnd-1');
    await changes(r, 3, HEAD_C, 'src/c.ts', 'fnd-2');
    expect((await r.round(3))?.state).toBe('closed');
    expect((await r.run())?.state).toBe('active');
    await r.ticks(1);
    expect(r.fakes.started.some(each => each.requestId === 'round:F12:4:fixer')).toBe(true);
    expect(r.fakes.started.some(each => each.requestId.endsWith(':design'))).toBe(false);
    expect(await r.rounds.designs.of('F12', 1)).toBeUndefined();
  });

  test('a round an earlier build left waiting in designing is a missed round: the run goes on without the review, the owner chooses', async () => {
    const r = await rig();
    await changes(r, 1, HEAD_A, 'src/a.ts');
    const open = (await r.round())?.n as number;
    await r.w.db.exec(`UPDATE rounds SET state = 'designing' WHERE task = 'F12' AND n = ${String(open)}`);
    await r.ticks(2);
    expect((await r.round(open))?.state).toBe('closed');
    expect((await r.round(open))?.missed).toBe(true);
    expect((await r.run())?.state).toBe('active');
    expect(
      r.fakes.notes.some(note =>
        note.includes(`Round ${String(open)} was missed: the design step of the loops is gone`),
      ),
    ).toBe(true);
    expect(r.fakes.started.some(each => each.requestId.endsWith(':design'))).toBe(false);
  });

  test('a decision an earlier build already recorded still briefs the next fixer', async () => {
    const r = await rig();
    await changes(r, 1, HEAD_A, 'src/a.ts');
    await r.w.db.exec(
      `INSERT INTO round_designs (task, generation, round, head_sha, visit, ferret, decision, invariant, why, started_at, answered_at)
         VALUES ('F12', 1, 1, '${HEAD_A}', 1, 'fy-old', 'patch', 'every write goes through the one door', 'the approach holds', 1, 2)`,
    );
    await r.ticks(2);
    const fixer = r.fakes.started.find(each => each.requestId.endsWith(':fixer'));
    expect(fixer?.prompt.startsWith('THE DESIGN REVIEW DECIDED')).toBe(true);
    expect(fixer?.prompt).toContain('patch: keep the approach, enforce every write goes through the one door');
  });
});
