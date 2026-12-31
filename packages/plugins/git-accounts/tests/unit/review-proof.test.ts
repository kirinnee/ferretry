/** The judge's pass on the head being merged (D18): proof every ferret merge needs, whoever says yes. */
import { describe, expect, test } from 'bun:test';
import type { GrantTask, MergeGrantFacts } from '../../daemon/lib/merge-grant/port.ts';
import { type GrantRequest, prUrlOf, reviewProof } from '../../daemon/lib/merge-grant/review-proof.ts';

const HEAD = 'a'.repeat(40);
const REQUEST: GrantRequest = { ferret: 'lead-1', repo: 'acme/app', number: 12, headSha: HEAD };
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
  topicsOn: async () => true,
  judgePassed: async (id, head) => head === HEAD && passed.includes(id),
});

describe('the judge’s pass covers a merge only when it is on this head for every linking task', () => {
  test('passed: proof, with no topic and nobody holding the task (those are consent)', async () => {
    expect(await reviewProof(facts([task('F1')], ['F1']), REQUEST)).toEqual({ passed: true });
  });

  test('no pass, a pass on an older head, or one linking task without it: no proof, named', async () => {
    const none = await reviewProof(facts([task('F1')], []), REQUEST);
    expect(none).toEqual({ passed: false, why: 'the rounds have not passed F1 on this commit' });
    const moved = await reviewProof(facts([task('F1')], ['F1']), { ...REQUEST, headSha: 'b'.repeat(40) });
    expect(moved).toMatchObject({ passed: false });
    const second = await reviewProof(facts([task('F1'), task('F2')], ['F1']), REQUEST);
    expect(second).toEqual({ passed: false, why: 'the rounds have not passed F2 on this commit' });
  });

  test('a closed child that links the pull request never blocks the proof; an open one still does', async () => {
    expect(await reviewProof(facts([task('F1'), task('F2')], ['F1'], ['F2']), REQUEST)).toEqual({ passed: true });
    expect(await reviewProof(facts([task('F1'), task('F2')], ['F2'], ['F2']), REQUEST)).toEqual({
      passed: false,
      why: 'the rounds have not passed F1 on this commit',
    });
    expect(await reviewProof(facts([task('F2')], [], ['F2']), REQUEST)).toEqual({
      passed: false,
      why: 'no open task on the board links this pull request',
      nobody: true,
    });
  });

  test('a task riding the unit without linking the pull request needs no pass of its own', async () => {
    expect(await reviewProof(facts([task('F1'), task('F3', [])], ['F1']), REQUEST)).toEqual({ passed: true });
  });

  test('a pull request no task links has no proof, and a read that fails is none', async () => {
    expect(await reviewProof(facts([], []), REQUEST)).toEqual({
      passed: false,
      why: 'no open task on the board links this pull request',
      nobody: true,
    });
    const broken: MergeGrantFacts = {
      ...facts([task('F1')], ['F1']),
      judgePassed: async () => {
        throw new Error('loops down');
      },
    };
    expect(await reviewProof(broken, REQUEST)).toEqual({
      passed: false,
      why: 'the board or the topic could not be read',
    });
  });

  test('where no rounds run here the proof says so and names the same reasons as anywhere else', async () => {
    const off = (base: MergeGrantFacts): MergeGrantFacts => ({ ...base, loopsOff: () => true });
    expect(await reviewProof(off(facts([task('F1')], [])), REQUEST)).toEqual({
      passed: false,
      why: 'the rounds have not passed F1 on this commit',
      loopsOff: true,
    });
    const broken: MergeGrantFacts = {
      ...off(facts([task('F1')], ['F1'])),
      judgePassed: async () => {
        throw new Error('loops down');
      },
    };
    expect(await reviewProof(broken, REQUEST)).toEqual({
      passed: false,
      why: 'the board or the topic could not be read',
      loopsOff: true,
    });
  });
});
