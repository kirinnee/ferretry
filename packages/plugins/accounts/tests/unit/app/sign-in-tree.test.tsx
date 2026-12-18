/**
 * THE SIGN-IN TREE VIEW (W1-7): the pure reading order and status words, and what the component draws from a tree the
 * daemon answered. Synthetic ids, names and hosts only.
 */
import { describe, expect, it } from 'bun:test';
import { SignInTreeView } from '../../../app/features/accounts/sign-in-tree.tsx';
import { statusOf, STATUS_WORDS, treeLines } from '../../../app/lib/sign-in-tree.ts';
import type { SignInTree, SignInTreeNode } from '../../../contract/routes/index.ts';
import { mount } from '../../support/app/dom.ts';

const SEEN = new Date(Date.now() - 2 * 3_600_000).toISOString();
const SI = (n: number): SignInTreeNode['signIn'] =>
  `si_${n.toString(16).padStart(16, '0')}` as SignInTreeNode['signIn'];
const node = (n: number, label: string, host: string, rest: Partial<SignInTreeNode> = {}): SignInTreeNode => ({
  signIn: SI(n),
  account: { id: label.toUpperCase(), label } as SignInTreeNode['account'],
  place: { kind: 'site', domains: [host], match: [] },
  signedIn: false,
  ...rest,
});

// Google (root, signed in) → GitHub (expired) → Vercel (never signed in here, held in `home`); Figma hangs off Google.
const TREE: SignInTree = {
  profile: 'work',
  nodes: [
    node(1, 'Google', 'google.test', { signedIn: true, seenAt: SEEN }),
    node(2, 'GitHub', 'github.test', { parent: SI(1), seenAt: SEEN }),
    node(3, 'Vercel', 'vercel.test', { parent: SI(2), elsewhere: ['home'] }),
    node(4, 'Figma', 'figma.test', { parent: SI(1), signedIn: true, seenAt: SEEN }),
  ],
};

describe('the tree in reading order (treeLines)', () => {
  it('should put the root first and each child directly under its provider, with its depth', () => {
    expect(treeLines(TREE).map(line => [line.node.account.label, line.depth])).toEqual([
      ['Google', 0],
      ['GitHub', 1],
      ['Vercel', 2],
      ['Figma', 1],
    ]);
  });

  it('should treat a node whose provider is missing as a root, and list a circle once instead of looping', () => {
    const orphan: SignInTree = { profile: 'work', nodes: [node(5, 'Lone', 'lone.test', { parent: SI(99) })] };
    expect(treeLines(orphan).map(line => line.depth)).toEqual([0]);
    const circle: SignInTree = {
      profile: 'work',
      nodes: [node(1, 'A', 'a.test', { parent: SI(2) }), node(2, 'B', 'b.test', { parent: SI(1) })],
    };
    expect(treeLines(circle)).toHaveLength(2);
  });

  it('should be empty for a profile with no nodes', () => {
    expect(treeLines({ profile: 'work', nodes: [] })).toEqual([]);
  });
});

describe('where a node stands (statusOf)', () => {
  it('should say signed in, expired (seen, then shown signed out) and needs sign-in (never seen here)', () => {
    const [google, github, vercel] = TREE.nodes as [SignInTreeNode, SignInTreeNode, SignInTreeNode];
    expect([statusOf(google), statusOf(github), statusOf(vercel)]).toEqual(['signed-in', 'expired', 'needs-sign-in']);
    expect(STATUS_WORDS).toEqual({
      'signed-in': 'Signed in',
      'needs-sign-in': 'Needs sign-in',
      expired: 'Expired',
    });
  });
});

describe('the tree on screen', () => {
  it('should draw `site · account · profile` per node, root first, with status and the elsewhere tag', async () => {
    const mounted = await mount(<SignInTreeView tree={TREE} />);
    try {
      expect(mounted.container.querySelector('ul[data-sign-in-tree="work"]')).not.toBeNull();
      const rows = [...mounted.container.querySelectorAll('[data-sign-in-node]')];
      expect(rows.map(row => row.querySelector('[data-sign-in-line]')?.textContent)).toEqual([
        'google.test · Google · work',
        'github.test · GitHub · work',
        'vercel.test · Vercel · work',
        'figma.test · Figma · work',
      ]);
      expect(rows.map(row => row.getAttribute('data-sign-in-status'))).toEqual([
        'signed-in',
        'expired',
        'needs-sign-in',
        'signed-in',
      ]);
      expect(rows.map(row => row.querySelector('.sr-only')?.textContent)).toEqual([
        'Level 1',
        'Level 2',
        'Level 3',
        'Level 2',
      ]);
      expect(rows.map(row => row.querySelector('[data-sign-in-badge]')?.textContent)).toEqual([
        'Signed in',
        'Expired',
        'Needs sign-in',
        'Signed in',
      ]);
      const elsewhere = mounted.container.querySelectorAll('[data-sign-in-elsewhere]');
      expect(elsewhere).toHaveLength(1);
      expect(elsewhere[0]?.textContent).toBe('elsewhere: home');
      expect(rows[2]?.contains(elsewhere[0] as Element)).toBe(true);
    } finally {
      await mounted.unmount();
    }
  });

  it('should cap the indent so a nine-link chain still fits a phone', async () => {
    const chain: SignInTree = {
      profile: 'work',
      nodes: Array.from({ length: 9 }, (_, index) =>
        node(index + 1, `N${index + 1}`, `n${index + 1}.test`, index === 0 ? {} : { parent: SI(index) }),
      ),
    };
    const mounted = await mount(<SignInTreeView tree={chain} />);
    try {
      const margins = [...mounted.container.querySelectorAll('[data-sign-in-node]')].map(
        row => (row as HTMLElement).style.marginInlineStart,
      );
      expect(margins.at(-1)).toBe('5rem');
      expect(new Set(margins).size).toBe(6);
    } finally {
      await mounted.unmount();
    }
  });
});
