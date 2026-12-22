/**
 * THE ORDER AND THE FOLDING OF THE ONE PACK PAGE, as pure functions of the pack's members and of which branches are open.
 *
 * The page names this ferret ("You are here"), and under it the ferrets IT started, in one band: that first row is always
 * drawn. Everything deeper is folded: a card says how many ferrets it started ("3 more below") and whether one of them, at
 * any depth, needs you; pressing it opens ITS ferrets, and a third level folds the same way. Folded branches are not built
 * into branches at all, so a pack of 150 costs one pass over the table and draws only what is open.
 *
 * Order, everywhere: needs you first, then working, then waiting, then ended; inside one state, the table's order. The set of
 * open branches belongs to the panel, not to the table, so an open branch stays open when the pack is read again.
 */
import type { PackRow, PackSelfRow } from '../../contract/index.ts';
import { type PackTone, toneOf, treeOf } from './pack-model.ts';

type Member = PackRow | PackSelfRow;

/** One card and what is drawn under it. `kids` is empty while the branch is folded. */
export interface Branch {
  readonly member: Member;
  /** The ferrets this one started, in order: drawn only while `open`. */
  readonly kids: readonly Branch[];
  /** How many ferrets this one started itself, folded or not. */
  readonly count: number;
  /** How many ferrets are under this one at any depth: what "N more below" says, and "Hide N" once it is open. */
  readonly below: number;
  readonly open: boolean;
  /** Some ferret below this one, at any depth, needs you: the fold button carries a dot. */
  readonly needsBelow: boolean;
}

const RANK: Readonly<Record<PackTone, number>> = { needs: 0, working: 1, starting: 1, idle: 2, done: 3 };

/** Needs you, working, waiting, ended; a stable sort, so the table's order stays inside one state. */
const inOrder = (members: readonly Member[]): readonly Member[] =>
  members
    .map((member, index) => ({ member, index }))
    .sort((a, b) => RANK[toneOf(a.member)] - RANK[toneOf(b.member)] || a.index - b.index)
    .map(entry => entry.member);

/**
 * The first row under the lead (`members[0]`, the asked ferret) and how each card below it is folded.
 * `open` holds the ids of the branches the reader opened; an id that is not in the pack is ignored.
 */
export function branchesOf(
  members: readonly Member[],
  open: ReadonlySet<string>,
  limit = Number.POSITIVE_INFINITY,
): {
  readonly here: Member | undefined;
  readonly first: readonly Branch[];
  /** How many cards are drawn (the first row and every open branch). */
  readonly drawn: number;
  /** How many ferrets are not drawn only because of `limit`: the page says so. */
  readonly held: number;
} {
  const { root, nodes } = treeOf(members);
  if (root === undefined) return { here: undefined, first: [], drawn: 0, held: 0 };
  let drawn = 0;
  let held = 0;
  // Whether any ferret below a node needs you, for every node, in one walk (children before parents).
  const needsBelow = new Map<string, boolean>();
  const belowCount = new Map<string, number>();
  const order: string[] = [root];
  for (let index = 0; index < order.length; index += 1)
    for (const child of nodes.get(order[index] as string)?.children ?? []) order.push(child);
  for (const id of order.reverse()) {
    belowCount.set(
      id,
      (nodes.get(id)?.children ?? []).reduce((sum, child) => sum + 1 + (belowCount.get(child) ?? 0), 0),
    );
    needsBelow.set(
      id,
      (nodes.get(id)?.children ?? []).some(
        child => needsBelow.get(child) === true || toneOf(nodes.get(child)?.member as Member) === 'needs',
      ),
    );
  }
  const membersOfIds = (ids: readonly string[]): readonly Member[] =>
    inOrder(ids.map(child => (nodes.get(child) as { member: Member }).member));
  /** The branches of `ids`, in order, while the limit allows; the rest are counted as held back. */
  const buildAll = (ids: readonly string[]): Branch[] => {
    const out: Branch[] = [];
    for (const member of membersOfIds(ids)) {
      if (drawn >= limit) held += weight(member.id);
      else out.push(build(member.id));
    }
    return out;
  };
  /** How many cards a ferret and everything open under it would have drawn. */
  const weight = (id: string): number =>
    1 + (open.has(id) ? (nodes.get(id)?.children ?? []).reduce((sum, child) => sum + weight(child), 0) : 0);
  const build = (id: string): Branch => {
    drawn += 1;
    const node = nodes.get(id);
    const children = node?.children ?? [];
    const isOpen = open.has(id) && children.length > 0;
    return {
      member: node?.member as Member,
      count: children.length,
      below: belowCount.get(id) ?? 0,
      open: isOpen,
      needsBelow: needsBelow.get(id) === true,
      kids: isOpen ? buildAll(children) : [],
    };
  };
  const first = buildAll(nodes.get(root)?.children ?? []);
  return { here: nodes.get(root)?.member, first, drawn, held };
}

/** A copy of `open` with `id` opened, or closed when it was open: the set it was given is never changed. */
export function withToggled(open: ReadonlySet<string>, id: string): ReadonlySet<string> {
  const next = new Set(open);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

/** Up to this many cards in the first row each get their own arrow; more are joined by one line to the band's frame. */
export const EACH_LINE_MAX = 6;

/** Every branch that has ferrets under it: "Open all" opens exactly these. */
export function openAll(members: readonly Member[]): ReadonlySet<string> {
  const { nodes } = treeOf(members);
  const ids = new Set<string>();
  for (const [id, node] of nodes) if (id !== members[0]?.id && node.children.length > 0) ids.add(id);
  return ids;
}
