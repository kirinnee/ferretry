import { describe, expect, it } from 'bun:test';
import { membersOf, treeOf } from '../../../../app/lib/pack-model.ts';
import { layoutTree } from '../../../../app/features/pack-tree/tree-layout.ts';
import { bigPack } from '../../../unit/support/pack-fixtures.ts';

/** The Pack tree's layout of the biggest pack the owner runs (60 live, 300 ended) takes well under a second. */
describe('layoutTree on a pack of 361', () => {
  it('lays every member out in under a second', () => {
    const tree = treeOf(membersOf(bigPack(60, 300)));
    const started = performance.now();
    const laid = layoutTree(tree.root, tree.nodes, new Set(tree.nodes.keys()));
    expect(laid.nodes).toHaveLength(361);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
