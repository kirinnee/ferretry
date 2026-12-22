import { MAX_TREE_NODES, type TreeNode, encodeMessage } from '../../contract/index.ts';

/**
 * PHONE-MADE TEXT CAN NEVER END THE LINK. Names, accessibility labels and ids are screen content: any app on a phone can write
 * them, and the channel's reader FAILS CLOSED on a label with a control character or an over-long one (it ends the whole link).
 * So every such string is cleaned (control, format and line-separator characters become a space) and cut to the contract's own
 * length (counted in the UTF-16 units zod counts, never through half a surrogate pair) before it is encoded.
 */
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu;

export function clean(value: string, max: number): string {
  const spaced = value.replace(UNSAFE, ' ').replace(/ {2,}/g, ' ').trim();
  if (spaced.length <= max) return spaced;
  const cut = spaced.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  // A high surrogate left at the end is half a character: drop it.
  return (last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut).trimEnd();
}

/** One row a driver read from a screen, in the phone's own pixels: a corner and a size. */
export interface ScreenRow {
  readonly role: string;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly tappable: boolean;
}

const whole = (value: number): number => (Number.isFinite(value) ? Math.round(value) : 0);
const size = (value: number): number => Math.max(0, whole(value));

/** The channel's rows from a screen's rows: cleaned, cut, numbered, at most {@link MAX_TREE_NODES}, and the whole message within its cap. */
export function treeRows(rows: readonly ScreenRow[]): readonly TreeNode[] {
  const nodes: TreeNode[] = rows.slice(0, MAX_TREE_NODES).map((row, at) => ({
    ref: `e${String(at + 1)}`,
    role: clean(row.role, 32),
    label: clean(row.label, 200),
    bounds: [whole(row.x), whole(row.y), size(row.width), size(row.height)],
    ...(row.tappable ? { actions: ['tap'] } : {}),
  }));
  // The message must fit MAX_MESSAGE_BYTES: the largest prefix that does (a tree is read from the top).
  const fits = (count: number): boolean =>
    encodeMessage({ t: 'tree', req: 0x7fff_ffff, nodes: nodes.slice(0, count) }) !== undefined;
  if (fits(nodes.length)) return nodes;
  let low = 0;
  let high = nodes.length;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle - 1;
  }
  return nodes.slice(0, low);
}
