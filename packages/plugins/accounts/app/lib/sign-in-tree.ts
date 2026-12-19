import type { SignInTree, SignInTreeNode } from '../../contract/routes/index.ts';

/**
 * THE SIGN-IN TREE AS LINES (W1-7), pure: the flat nodes the daemon answers, put in reading order, root first, each child
 * under its provider, with its depth and the words for its status. Nothing here reads a store or a page.
 */

/** One node's standing in its profile, in the owner's words. `expired`: it was live here and a page has shown it signed out since. */
export type TreeStatus = 'signed-in' | 'needs-sign-in' | 'expired';

export const STATUS_WORDS: Readonly<Record<TreeStatus, string>> = {
  'signed-in': 'Signed in',
  'needs-sign-in': 'Needs sign-in',
  expired: 'Expired',
};

export const statusOf = (node: SignInTreeNode): TreeStatus =>
  node.signedIn ? 'signed-in' : node.seenAt === undefined ? 'needs-sign-in' : 'expired';

export interface TreeLine {
  readonly node: SignInTreeNode;
  /** 0 for a root. */
  readonly depth: number;
}

/**
 * Depth first, roots first, siblings in the daemon's order (sign-in id). A node whose parent is not in the tree is a root,
 * and a circle that somehow arrived still ends: every node is listed once.
 */
export function treeLines(tree: SignInTree): readonly TreeLine[] {
  const present = new Set(tree.nodes.map(node => node.signIn));
  const childrenOf = (id: string): readonly SignInTreeNode[] => tree.nodes.filter(node => node.parent === id);
  const lines: TreeLine[] = [];
  const listed = new Set<string>();
  const walk = (node: SignInTreeNode, depth: number): void => {
    if (listed.has(node.signIn)) return;
    listed.add(node.signIn);
    lines.push({ node, depth });
    for (const child of childrenOf(node.signIn)) walk(child, depth + 1);
  };
  for (const node of tree.nodes) if (node.parent === undefined || !present.has(node.parent)) walk(node, 0);
  for (const node of tree.nodes) walk(node, 0);
  return lines;
}
