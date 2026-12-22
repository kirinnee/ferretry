/**
 * THE PACK TREE'S LAYOUT: a pure, left-to-right tidy tree. A leaf takes the next free row; a parent sits centred on its
 * children; a column is one depth. It knows nothing of React or the DOM, so its geometry is a unit test, and the canvas
 * only draws what it returns. Boxes never overlap: two nodes in one column are at least `NODE_H + ROW_GAP` apart.
 */
import type { PackNode } from '../../lib/pack-model.ts';

export const NODE_W = 248;
/** Four lines: who, card and price, turns and tokens, context. */
export const NODE_H = 96;
export const COL_GAP = 48;
const ROW_GAP = 10;
export const PAD = 12;

interface LaidNode {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly depth: number;
}

interface LaidLink {
  readonly from: string;
  readonly to: string;
  /** An SVG cubic path from the parent's right edge to the child's left edge. */
  readonly d: string;
}

export interface TreeLayout {
  readonly nodes: readonly LaidNode[];
  readonly links: readonly LaidLink[];
  readonly width: number;
  readonly height: number;
}

const EMPTY: TreeLayout = { nodes: [], links: [], width: 0, height: 0 };

/** Lays out the tree under `root`, drawing at most `limit` nodes (breadth-first, so the shallow ones win). */
export function layoutTree(
  root: string | undefined,
  nodes: ReadonlyMap<string, PackNode>,
  limit = Number.POSITIVE_INFINITY,
): TreeLayout {
  if (root === undefined || !nodes.has(root)) return EMPTY;
  // Breadth-first pick of what may be drawn, so a cut never leaves a child without its parent.
  const drawn = new Set<string>([root]);
  const order: string[] = [root];
  for (let index = 0; index < order.length && drawn.size < limit; index += 1) {
    for (const child of nodes.get(order[index] as string)?.children ?? []) {
      if (drawn.size >= limit) break;
      if (drawn.has(child) || !nodes.has(child)) continue;
      drawn.add(child);
      order.push(child);
    }
  }
  const kids = (id: string): readonly string[] => (nodes.get(id)?.children ?? []).filter(child => drawn.has(child));
  const slot = new Map<string, number>();
  const depthOf = new Map<string, number>([[root, 0]]);
  let nextSlot = 0;
  // Iterative post-order: a node's slot is known once its children's are.
  const stack: { id: string; entered: boolean }[] = [{ id: root, entered: false }];
  while (stack.length > 0) {
    const top = stack[stack.length - 1] as { id: string; entered: boolean };
    const children = kids(top.id);
    if (!top.entered) {
      top.entered = true;
      for (const child of [...children].reverse()) {
        depthOf.set(child, (depthOf.get(top.id) ?? 0) + 1);
        stack.push({ id: child, entered: false });
      }
      continue;
    }
    stack.pop();
    if (children.length === 0) {
      slot.set(top.id, nextSlot);
      nextSlot += 1;
    } else {
      const first = slot.get(children[0] as string) as number;
      const last = slot.get(children[children.length - 1] as string) as number;
      slot.set(top.id, (first + last) / 2);
    }
  }
  const laid = order.map(
    (id): LaidNode => ({
      id,
      depth: depthOf.get(id) ?? 0,
      x: PAD + (depthOf.get(id) ?? 0) * (NODE_W + COL_GAP),
      y: PAD + (slot.get(id) ?? 0) * (NODE_H + ROW_GAP),
    }),
  );
  const at = new Map(laid.map(node => [node.id, node] as const));
  const links = laid.flatMap((parent): LaidLink[] =>
    kids(parent.id).flatMap(child => {
      const to = at.get(child);
      if (to === undefined) return [];
      const x1 = parent.x + NODE_W;
      const y1 = parent.y + NODE_H / 2;
      const y2 = to.y + NODE_H / 2;
      const mid = (x1 + to.x) / 2;
      // The line stops at the child's edge, where its arrowhead points: the direction is parent → child.
      return [{ from: parent.id, to: child, d: `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${to.x - 1} ${y2}` }];
    }),
  );
  const maxDepth = Math.max(...laid.map(node => node.depth));
  return {
    nodes: laid,
    links,
    width: PAD * 2 + (maxDepth + 1) * NODE_W + maxDepth * COL_GAP,
    height: PAD * 2 + Math.max(0, nextSlot - 1) * (NODE_H + ROW_GAP) + NODE_H,
  };
}

/** A viewport transform: the canvas layer is drawn at `translate(x, y) scale(scale)`. */
export interface View {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

export const MIN_SCALE = 0.15;
/** A tree opens no smaller than this, so a card is readable at once; a bigger tree is panned, and "Fit" shows it whole. */
export const READ_SCALE = 0.85;
export const MAX_SCALE = 1.6;

const clampScale = (scale: number): number => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/** The view that shows the whole layout inside `viewport`, centred, never larger than life (1). */
export function fitView(layout: TreeLayout, viewport: { readonly width: number; readonly height: number }): View {
  if (layout.width === 0 || viewport.width <= 0 || viewport.height <= 0) return { x: 0, y: 0, scale: 1 };
  const scale = clampScale(Math.min(1, viewport.width / layout.width, viewport.height / layout.height));
  return {
    scale,
    x: Math.round(Math.max(0, (viewport.width - layout.width * scale) / 2)),
    y: Math.round(Math.max(0, (viewport.height - layout.height * scale) / 2)),
  };
}

/**
 * The view a tree OPENS at: the whole tree when it fits at a readable size, else the readable size (`READ_SCALE`) on the asked
 * ferret (`hereId`), "you are here": in the middle of the window's height, and sideways so that it AND the ferret that started it
 * are in view (the starter's left edge at the window's left edge) — or, when both do not fit, the asked ferret's right edge at the
 * window's right edge. The reader pans from there; "Fit" shows the whole tree.
 */
export function openView(
  layout: TreeLayout,
  viewport: { readonly width: number; readonly height: number },
  hereId: string | undefined,
): View {
  const whole = fitView(layout, viewport);
  if (whole.scale >= READ_SCALE) return whole;
  const lead = layout.nodes.find(node => node.id === hereId);
  const scale = READ_SCALE;
  return {
    scale,
    x: Math.round(openX(layout, viewport.width, lead, scale)),
    y: Math.round(lead === undefined ? 0 : viewport.height / 2 - (lead.y + NODE_H / 2) * scale),
  };
}

/** The space kept between a card and the window's edge when the view opens on it. */
const OPEN_MARGIN = 8;

/** The sideways offset a tree opens at: see {@link openView}. */
function openX(layout: TreeLayout, width: number, lead: LaidNode | undefined, scale: number): number {
  if (layout.width * scale <= width) return Math.max(0, (width - layout.width * scale) / 2);
  if (lead === undefined) return 0;
  const from = layout.links.find(link => link.to === lead.id)?.from;
  const starter = layout.nodes.find(node => node.id === from);
  const left = (starter ?? lead).x;
  const right = lead.x + NODE_W;
  return (right - left) * scale + 2 * OPEN_MARGIN <= width
    ? OPEN_MARGIN - left * scale
    : width - OPEN_MARGIN - right * scale;
}

/** Zooms by `factor` keeping the layout point under `anchor` (viewport coordinates) where it is. */
export function zoomAt(view: View, anchor: { readonly x: number; readonly y: number }, factor: number): View {
  const scale = clampScale(view.scale * factor);
  const ratio = scale / view.scale;
  return { scale, x: anchor.x - (anchor.x - view.x) * ratio, y: anchor.y - (anchor.y - view.y) * ratio };
}

export const panBy = (view: View, dx: number, dy: number): View => ({ ...view, x: view.x + dx, y: view.y + dy });
