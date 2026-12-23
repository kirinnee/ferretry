/** The tree of a session, read from the ferrets an answer holds: the root, the chain, and every way it must not hang or throw. */
import { describe, expect, it } from 'bun:test';
import { MAX_TREE_DEPTH, treeReader } from '../../../daemon/lib/analytics/tree.ts';

describe('treeReader', () => {
  it('gives a lead alone as its own root and its own chain', () => {
    const tree = treeReader([{ id: 'lead' }]);

    expect(tree.rootOf('lead')).toBe('lead');
    expect(tree.chainOf('lead')).toEqual(['lead']);
  });

  it('roots a helper and a helper of a helper at the lead, nearest first in the chain', () => {
    const tree = treeReader([
      { id: 'lead', parent: null },
      { id: 'mid', parent: 'lead' },
      { id: 'leaf', parent: 'mid' },
    ]);

    expect(tree.rootOf('leaf')).toBe('lead');
    expect(tree.rootOf('mid')).toBe('lead');
    expect(tree.chainOf('leaf')).toEqual(['leaf', 'mid', 'lead']);
    expect(tree.chainOf('mid')).toEqual(['mid', 'lead']);
  });

  it('lets the registry win when a ferret is listed twice: the first parent listed is kept', () => {
    const tree = treeReader([
      { id: 'helper', parent: 'new-lead' },
      { id: 'new-lead' },
      { id: 'helper', parent: 'old-lead' },
      { id: 'old-lead' },
    ]);

    expect(tree.rootOf('helper')).toBe('new-lead');
  });

  it('stops at a parent nobody lists: the ferret is the root of what is known', () => {
    const tree = treeReader([{ id: 'orphan', parent: 'ghost' }]);

    expect(tree.rootOf('orphan')).toBe('orphan');
    expect(tree.chainOf('orphan')).toEqual(['orphan']);
  });

  it('stands an id nobody listed for itself, so {tree=<own id>} still finds it', () => {
    const tree = treeReader([{ id: 'a' }]);

    expect(tree.chainOf('stranger')).toEqual(['stranger']);
    expect(tree.rootOf('stranger')).toBe('stranger');
  });

  it('reads an empty parent as no parent', () => {
    const tree = treeReader([
      { id: 'a', parent: '' },
      { id: 'b', parent: 'a' },
    ]);

    expect(tree.rootOf('b')).toBe('a');
    expect(tree.chainOf('a')).toEqual(['a']);
  });

  it('does not hang or throw on a cycle: each ferret of it stands for itself', () => {
    const tree = treeReader([
      { id: 'a', parent: 'b' },
      { id: 'b', parent: 'c' },
      { id: 'c', parent: 'a' },
      { id: 'self', parent: 'self' },
    ]);

    expect(tree.chainOf('a')).toEqual(['a']);
    expect(tree.rootOf('b')).toBe('b');
    expect(tree.chainOf('self')).toEqual(['self']);
  });

  it('does not hang or throw on a chain of more than 200: the ferret stands for itself', () => {
    const members = Array.from({ length: MAX_TREE_DEPTH + 50 }, (_, n) => ({
      id: `f${String(n)}`,
      parent: n === 0 ? null : `f${String(n - 1)}`,
    }));
    const tree = treeReader(members);

    expect(tree.chainOf(`f${String(MAX_TREE_DEPTH + 49)}`)).toEqual([`f${String(MAX_TREE_DEPTH + 49)}`]);
    // A ferret high enough up the same chain is still read whole.
    expect(tree.rootOf('f10')).toBe('f0');
    expect(tree.chainOf('f10')).toHaveLength(11);
  });

  it('reads 3,060 ferrets in packs of four well inside a request', () => {
    const members = Array.from({ length: 3_060 }, (_, n) => ({
      id: `s${String(n)}`,
      parent: n % 4 === 0 ? null : `s${String(n - 1)}`,
    }));
    const started = performance.now();
    const tree = treeReader(members);
    const roots = new Set(members.map(member => tree.rootOf(member.id)));
    const elapsed = performance.now() - started;

    expect(roots.size).toBe(765);
    expect(elapsed).toBeLessThan(250);
  });
});
