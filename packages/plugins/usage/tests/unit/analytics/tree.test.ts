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

  it('ends the chain with a parent nobody lists: a lead whose row was never written is still the root of its helpers', () => {
    const tree = treeReader([
      { id: 'h1', parent: 'ghost' },
      { id: 'h2', parent: 'ghost' },
      { id: 'g1', parent: 'h1' },
    ]);

    expect(tree.chainOf('h1')).toEqual(['h1', 'ghost']);
    expect(tree.rootOf('h2')).toBe('ghost');
    expect(tree.rootOf('g1')).toBe('ghost');
    expect(tree.holds('ghost', 'g1')).toBe(true);
    expect(tree.holds('h1', 'g1')).toBe(true);
    expect(tree.holds('h1', 'h2')).toBe(false);
  });

  it('does not end a chain at a parent the reader may not read: a ferret caller never sees its own lead as the root', () => {
    const tree = treeReader(
      [
        { id: 'mid', parent: 'lead' },
        { id: 'leaf', parent: 'mid' },
      ],
      { canSee: id => id !== 'lead' },
    );

    expect(tree.rootOf('leaf')).toBe('mid');
    expect(tree.rootOf('mid')).toBe('mid');
    expect(tree.holds('lead', 'leaf')).toBe(false);
  });

  it('closes a hole in the middle for the matcher with the lineage index: a ferret in no row and no list', () => {
    // lead > gone > kid: "gone" has neither a row nor a place in the list, so the walk ends there ...
    const touches = (ancestor: string, ferret: string): boolean => ancestor === 'lead' && ferret === 'kid';
    const tree = treeReader([{ id: 'lead' }, { id: 'kid', parent: 'gone' }], { touches });

    expect(tree.rootOf('kid')).toBe('gone');
    // ... and {tree=lead} still keeps the kid, because the index says the lead started it.
    expect(tree.holds('lead', 'kid')).toBe(true);
    expect(tree.holds('lead', 'lead')).toBe(true);
    expect(tree.holds('kid', 'lead')).toBe(false);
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

  it('gives the same chains whichever ferret of a long pack is asked first (the walk joins what is known)', () => {
    const members = Array.from({ length: 150 }, (_, n) => ({
      id: `c${String(n)}`,
      parent: n === 0 ? null : `c${String(n - 1)}`,
    }));
    const leafFirst = treeReader(members);
    const rootFirst = treeReader(members);
    leafFirst.rootOf('c149');
    for (let n = 0; n < 150; n += 1) rootFirst.rootOf(`c${String(n)}`);

    for (let n = 0; n < 150; n += 1) {
      const id = `c${String(n)}`;
      expect(leafFirst.chainOf(id)).toEqual(rootFirst.chainOf(id));
      expect(leafFirst.rootOf(id)).toBe('c0');
      expect(leafFirst.chainOf(id)).toHaveLength(n + 1);
    }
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
