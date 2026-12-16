import { describe, expect, test } from 'bun:test';
import { SpecVersionSchema, supersede, type TreeNode } from '../../../contract/index.ts';

const node = (id: string, parent: string | null, stage: TreeNode['stage'] = 'work', running = false): TreeNode => ({
  id,
  parent,
  stage,
  running,
});

const TREE: readonly TreeNode[] = [
  node('root', null, 'work', true),
  node('a', 'root', 'work', true),
  node('a1', 'a', 'spec'),
  node('b', 'root', 'built'),
  node('done-child', 'root', 'done'),
  node('dropped-child', 'root', 'dropped'),
  node('other', null, 'work', true),
  node('other-child', 'other', 'work', true),
];

describe('supersede', () => {
  test('stops at the end of the round, voids rulings and approvals, keeps the branch', () => {
    const result = supersede({ task: 'root', version: 2, approved: true }, 'actually, use the other API', TREE);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.stopAt).toBe('end-of-round');
    expect(result.value.voidRulings).toBe(true);
    expect(result.value.voidApprovals).toBe(true);
    expect(result.value.keepBranch).toBe(true);
    expect(result.value.newVersion).toEqual({ task: 'root', version: 3 });
  });

  test('the children to re-triage are every unfinished descendant, parents first, and nothing else', () => {
    const result = supersede({ task: 'root', version: 1, approved: true }, 'new words', TREE);
    expect(result.ok && result.value.childrenToRetriage).toEqual(['a', 'b', 'a1']);
  });

  test('only the running tasks of this task and below are told to stop', () => {
    const result = supersede({ task: 'root', version: 1, approved: true }, 'new words', TREE);
    expect(result.ok && result.value.stopRunning).toEqual(['root', 'a']);
  });

  test('a leaf has no children to re-triage', () => {
    const result = supersede({ task: 'a1', version: 1, approved: true }, 'new words', TREE);
    expect(result.ok && result.value.childrenToRetriage).toEqual([]);
    expect(result.ok && result.value.stopRunning).toEqual([]);
  });

  test('the plan does not read or change the snapshot', () => {
    const before = JSON.stringify(TREE);
    supersede({ task: 'root', version: 1, approved: true }, 'new words', TREE);
    expect(JSON.stringify(TREE)).toBe(before);
  });

  test('a snapshot with a loop terminates', () => {
    const loop = [node('x', 'y', 'work', true), node('y', 'x', 'work')];
    const result = supersede({ task: 'x', version: 1, approved: true }, 'new words', loop);
    expect(result.ok && result.value.childrenToRetriage).toEqual(['y']);
  });

  test('a change of mind with no new words is refused', () => {
    const result = supersede({ task: 'root', version: 1, approved: true }, '   ', TREE);
    expect(result.ok ? null : result.error.code).toBe('no-new-words');
  });

  test('a task that is not in the tree is refused', () => {
    const result = supersede({ task: 'nope', version: 1, approved: true }, 'new words', TREE);
    expect(result.ok ? null : result.error.code).toBe('unknown-task');
  });

  test.each(['done', 'dropped', 'superseded'] as const)('a %s task is not superseded', stage => {
    const result = supersede({ task: 'z', version: 1, approved: true }, 'new words', [node('z', null, stage)]);
    expect(result.ok ? null : result.error.code).toBe('already-finished');
  });

  test('a spec that was never approved is refused: there is nothing to void', () => {
    const result = supersede({ task: 'root', version: 1, approved: false }, 'new words', TREE);
    expect(result.ok ? null : result.error.code).toBe('never-approved');
    const early = supersede({ task: 't', version: 1, approved: false }, 'new words', [node('t', null, 'triage')]);
    expect(early.ok).toBe(false);
  });

  test('a row listed twice in the snapshot is one task, listed once in both lists', () => {
    const tree = [node('r', null, 'work', true), node('c', 'r', 'work', true), node('c', 'r', 'work', true)];
    const result = supersede({ task: 'r', version: 1, approved: true }, 'new words', tree);
    expect(result.ok && result.value.childrenToRetriage).toEqual(['c']);
    expect(result.ok && result.value.stopRunning).toEqual(['r', 'c']);
  });

  test('a version that cannot be raised is refused, never returned as an invalid new version', () => {
    const result = supersede({ task: 'z', version: Number.MAX_SAFE_INTEGER, approved: true }, 'new words', [
      node('z', null),
    ]);
    expect(result.ok ? null : result.error.code).toBe('version-exhausted');
    const last = supersede({ task: 'z', version: Number.MAX_SAFE_INTEGER - 1, approved: true }, 'new words', [
      node('z', null),
    ]);
    expect(last.ok && SpecVersionSchema.safeParse(last.value.newVersion).success).toBe(true);
  });

  test('a parked task can be superseded', () => {
    expect(supersede({ task: 'z', version: 1, approved: true }, 'new words', [node('z', null, 'parked')]).ok).toBe(
      true,
    );
  });
});
