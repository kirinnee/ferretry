/** The judge's pass on the head being merged (D18): proof every ferret merge needs, whoever says yes. */
import { describe, expect, test } from 'bun:test';
import type { GrantTask, MergeGrantFacts } from '../../daemon/lib/merge-grant/port.ts';
import { type GrantRequest, prUrlOf, reviewProof } from '../../daemon/lib/merge-grant/review-proof.ts';

const HEAD = 'a'.repeat(40);
const REQUEST: GrantRequest = { ferret: 'lead-1', repo: 'acme/app', number: 12, headSha: HEAD, base: 'main' };
const task = (id: string, prs: readonly string[] = [prUrlOf('acme/app', 12)]): GrantTask => ({
  id,
  prs,
  topic: undefined,
  holders: [],
  parent: undefined,
});

const facts = (
  tasks: readonly GrantTask[],
  passed: readonly string[],
  closed: readonly string[] = [],
): MergeGrantFacts => ({
  gate: async () => ({
    unit: tasks.map(each => each.id),
    linking: tasks.filter(each => !closed.includes(each.id)).map(each => each.id),
    unreadable: false,
  }),
  task: async id => tasks.find(each => each.id === id),
  autonomy: async () => undefined,
  judgePassed: async (id, head) => head === HEAD && passed.includes(id),
});

describe('the judge’s pass covers a merge only when it is on this head for every linking task', () => {
  test('passed: proof, with no topic and nobody holding the task (those are consent)', async () => {
    expect(await reviewProof(facts([task('F1')], ['F1']), REQUEST)).toEqual({ passed: true });
  });

  test('no pass, a pass on an older head, or one linking task without it: no proof, named', async () => {
    const none = await reviewProof(facts([task('F1')], []), REQUEST);
    expect(none).toEqual({
      passed: false,
      why: 'the rounds have not passed F1 on this commit, or the GitHub checks that its plan names or the branch requires (at least one) have not all passed on it',
    });
    const moved = await reviewProof(facts([task('F1')], ['F1']), { ...REQUEST, headSha: 'b'.repeat(40) });
    expect(moved).toMatchObject({ passed: false });
    const second = await reviewProof(facts([task('F1'), task('F2')], ['F1']), REQUEST);
    expect(second).toEqual({
      passed: false,
      why: 'the rounds have not passed F2 on this commit, or the GitHub checks that its plan names or the branch requires (at least one) have not all passed on it',
    });
  });

  test('a closed child that links the pull request never blocks the proof; an open one still does', async () => {
    expect(await reviewProof(facts([task('F1'), task('F2')], ['F1'], ['F2']), REQUEST)).toEqual({ passed: true });
    expect(await reviewProof(facts([task('F1'), task('F2')], ['F2'], ['F2']), REQUEST)).toEqual({
      passed: false,
      why: 'the rounds have not passed F1 on this commit, or the GitHub checks that its plan names or the branch requires (at least one) have not all passed on it',
    });
    expect(await reviewProof(facts([task('F2')], [], ['F2']), REQUEST)).toEqual({
      passed: false,
      why: 'no open task on the board links this pull request',
    });
  });

  test('the judge is told where the merge goes, so the checks of that repository and branch count', async () => {
    const asked: unknown[] = [];
    const told: MergeGrantFacts = {
      ...facts([task('F1')], ['F1']),
      judgePassed: async (...args) => {
        asked.push(args);
        return true;
      },
    };
    expect(await reviewProof(told, REQUEST)).toEqual({ passed: true });
    expect(asked).toEqual([['F1', HEAD, { repo: 'acme/app', base: 'main' }]]);
  });

  test('a task riding the unit without linking the pull request needs no pass of its own', async () => {
    expect(await reviewProof(facts([task('F1'), task('F3', [])], ['F1']), REQUEST)).toEqual({ passed: true });
  });

  test('a pull request no task links has no proof, and a read that fails is none', async () => {
    expect(await reviewProof(facts([], []), REQUEST)).toEqual({
      passed: false,
      why: 'no open task on the board links this pull request',
    });
    const broken: MergeGrantFacts = {
      ...facts([task('F1')], ['F1']),
      judgePassed: async () => {
        throw new Error('loops down');
      },
    };
    expect(await reviewProof(broken, REQUEST)).toEqual({
      passed: false,
      why: 'the board, the topic or the judge could not be read',
    });
  });
});
