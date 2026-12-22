/**
 * THE PACK TREE'S LAYOUT: a pure, left-to-right tidy tree of the cards that are OPEN. A card whose id is in `open` shows the
 * ferrets it started, to its right; a card that is not shows none, so a folded branch costs nothing to lay out or to draw. A leaf
 * takes the next free row, a parent sits centred on its children, a column is one depth. It knows nothing of React or the DOM,
 * so its geometry and every view rule below are unit tests, and the canvas only draws what it returns. Cards never overlap: two
 * in one column are at least `CARD_H + ROW_GAP` apart.
 */
import { type PackNode, toneOf } from '../../lib/pack-model.ts';

export const CARD_W = 240;
export const CARD_H = 84;
/** The gap between two columns holds the line and the fold button that sits on the card's right edge. */
export const COL_GAP = 64;
const ROW_GAP = 12;
export const PAD = 16;

export interface LaidNode {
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
  /** In tree order (a card, then everything under it, then its next brother): the order Tab walks them in. */
  readonly nodes: readonly LaidNode[];
  readonly links: readonly LaidLink[];
  readonly width: number;
  readonly height: number;
}

const EMPTY: TreeLayout = { nodes: [], links: [], width: 0, height: 0 };

/** What a folded card says: how many ferrets are under it at any depth, and whether one of them needs the reader. */
export interface Below {
  readonly below: number;
  readonly needsYou: boolean;
}

/** For every node, everyone under it (not only the next level) and whether any of them needs you. One pass over the table. */
export function belowOf(nodes: ReadonlyMap<string, PackNode>): ReadonlyMap<string, Below> {
  const out = new Map<string, Below>();
  const visiting = new Set<string>();
  for (const start of nodes.keys()) {
    if (out.has(start)) continue;
    const stack: { id: string; entered: boolean }[] = [{ id: start, entered: false }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1] as { id: string; entered: boolean };
      const children = (nodes.get(top.id)?.children ?? []).filter(child => nodes.has(child));
      if (!top.entered) {
        top.entered = true;
        visiting.add(top.id);
        for (const child of children)
          if (!out.has(child) && !visiting.has(child)) stack.push({ id: child, entered: false });
        continue;
      }
      stack.pop();
      visiting.delete(top.id);
      let below = 0;
      let needsYou = false;
      for (const child of children) {
        const under = out.get(child);
        below += 1 + (under?.below ?? 0);
        const member = nodes.get(child)?.member;
        needsYou ||= (member !== undefined && toneOf(member) === 'needs') || under?.needsYou === true;
      }
      out.set(top.id, { below, needsYou });
    }
  }
  return out;
}

/**
 * Lays out the tree under `root`: the children of a card are drawn only when its id is in `open`, and at most `limit` cards are
 * drawn (breadth-first, so the shallow ones win and a cut never leaves a card without the one it hangs from).
 */
export function layoutTree(
  root: string | undefined,
  nodes: ReadonlyMap<string, PackNode>,
  open: ReadonlySet<string>,
  limit = Number.POSITIVE_INFINITY,
): TreeLayout {
  if (root === undefined || !nodes.has(root)) return EMPTY;
  const shownKids = (id: string): readonly string[] => (open.has(id) ? (nodes.get(id)?.children ?? []) : []);
  const drawn = new Set<string>([root]);
  const queue: string[] = [root];
  for (let index = 0; index < queue.length && drawn.size < limit; index += 1) {
    for (const child of shownKids(queue[index] as string)) {
      if (drawn.size >= limit) break;
      if (drawn.has(child) || !nodes.has(child)) continue;
      drawn.add(child);
      queue.push(child);
    }
  }
  const kids = (id: string): readonly string[] => shownKids(id).filter(child => drawn.has(child));
  const slot = new Map<string, number>();
  const depthOf = new Map<string, number>([[root, 0]]);
  const order: string[] = [];
  let nextSlot = 0;
  // Iterative: a card is recorded when first met (tree order) and given its row once its children have theirs.
  const stack: { id: string; entered: boolean }[] = [{ id: root, entered: false }];
  while (stack.length > 0) {
    const top = stack[stack.length - 1] as { id: string; entered: boolean };
    const children = kids(top.id);
    if (!top.entered) {
      top.entered = true;
      order.push(top.id);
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
      x: PAD + (depthOf.get(id) ?? 0) * (CARD_W + COL_GAP),
      y: PAD + (slot.get(id) ?? 0) * (CARD_H + ROW_GAP),
    }),
  );
  const at = new Map(laid.map(node => [node.id, node] as const));
  const links = laid.flatMap((parent): LaidLink[] =>
    kids(parent.id).flatMap(child => {
      const to = at.get(child);
      if (to === undefined) return [];
      const x1 = parent.x + CARD_W;
      const y1 = parent.y + CARD_H / 2;
      const y2 = to.y + CARD_H / 2;
      const mid = (x1 + to.x) / 2;
      // The line stops at the child's edge, where its arrowhead points: the direction is parent → child.
      return [{ from: parent.id, to: child, d: `M${x1} ${y1}C${mid} ${y1} ${mid} ${y2} ${to.x - 1} ${y2}` }];
    }),
  );
  const maxDepth = Math.max(...laid.map(node => node.depth));
  return {
    nodes: laid,
    links,
    width: PAD * 2 + (maxDepth + 1) * CARD_W + maxDepth * COL_GAP,
    height: PAD * 2 + Math.max(0, nextSlot - 1) * (CARD_H + ROW_GAP) + CARD_H,
  };
}

/** A viewport transform: the canvas layer is drawn at `translate(x, y) scale(scale)`. */
export interface View {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export const MIN_SCALE = 0.15;
/** A tree opens at life size at least (12 px text is 12 px on the screen), so a card is readable at once. */
export const READ_SCALE = 1;
export const MAX_SCALE = 1.6;

const clampScale = (scale: number): number => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/** The view that shows the whole layout inside `viewport`, centred, never larger than life (1). */
export function fitView(layout: TreeLayout, viewport: Size): View {
  if (layout.width === 0 || viewport.width <= 0 || viewport.height <= 0) return { x: 0, y: 0, scale: 1 };
  const scale = clampScale(Math.min(1, viewport.width / layout.width, viewport.height / layout.height));
  return {
    scale,
    x: Math.round(Math.max(0, (viewport.width - layout.width * scale) / 2)),
    y: Math.round(Math.max(0, (viewport.height - layout.height * scale) / 2)),
  };
}

/** The space kept between a card and the window's edge when the view moves to it. */
const MARGIN = 16;

/**
 * The view a tree OPENS at (and "Back to You are here" returns to): the whole tree when it fits at life size, else life size on
 * the asked ferret (`hereId`), in the middle of the window's height, and sideways so that it AND the ferret that started it are in
 * view (the starter's left edge at the window's left edge) — or, when both do not fit, the asked ferret's right edge at the
 * window's right edge.
 */
export function openView(layout: TreeLayout, viewport: Size, hereId: string | undefined): View {
  const whole = fitView(layout, viewport);
  if (whole.scale >= READ_SCALE) return whole;
  const lead = layout.nodes.find(node => node.id === hereId);
  const scale = READ_SCALE;
  return {
    scale,
    x: Math.round(openX(layout, viewport.width, lead, scale)),
    y: Math.round(lead === undefined ? 0 : viewport.height / 2 - (lead.y + CARD_H / 2) * scale),
  };
}

function openX(layout: TreeLayout, width: number, lead: LaidNode | undefined, scale: number): number {
  if (layout.width * scale <= width) return Math.max(0, (width - layout.width * scale) / 2);
  if (lead === undefined) return 0;
  const from = layout.links.find(link => link.to === lead.id)?.from;
  const starter = layout.nodes.find(node => node.id === from);
  const left = (starter ?? lead).x;
  const right = lead.x + CARD_W;
  return (right - left) * scale + 2 * MARGIN <= width ? MARGIN - left * scale : width - MARGIN - right * scale;
}

/** Zooms by `factor` keeping the layout point under `anchor` (viewport coordinates) where it is. */
export function zoomAt(view: View, anchor: { readonly x: number; readonly y: number }, factor: number): View {
  const scale = clampScale(view.scale * factor);
  const ratio = scale / view.scale;
  return { scale, x: anchor.x - (anchor.x - view.x) * ratio, y: anchor.y - (anchor.y - view.y) * ratio };
}

export const panBy = (view: View, dx: number, dy: number): View => ({ ...view, x: view.x + dx, y: view.y + dy });

/** Whether any card of `layout` is at least partly inside the window at `view`. */
export function cardInView(layout: TreeLayout, view: View, viewport: Size): boolean {
  return layout.nodes.some(
    node =>
      view.x + (node.x + CARD_W) * view.scale > 0 &&
      view.x + node.x * view.scale < viewport.width &&
      view.y + (node.y + CARD_H) * view.scale > 0 &&
      view.y + node.y * view.scale < viewport.height,
  );
}

/**
 * THE TREE CANNOT BE LOST: a move that would leave no card in the window is not made (a move in one direction only is, when
 * that one still leaves a card), so "Back to You are here" is never the only way out of an empty window.
 */
export function keepInView(from: View, to: View, layout: TreeLayout, viewport: Size): View {
  if (viewport.width <= 0 || layout.nodes.length === 0 || cardInView(layout, to, viewport)) return to;
  const sideways = { ...to, y: from.y };
  if (cardInView(layout, sideways, viewport)) return sideways;
  const upDown = { ...to, x: from.x };
  return cardInView(layout, upDown, viewport) ? upDown : from;
}

/** The view that keeps the card that was at `before` (layout coordinates, at `view`) at the same place on the screen at `after`. */
export const holdCard = (
  view: View,
  before: { readonly x: number; readonly y: number },
  after: { readonly x: number; readonly y: number },
): View => ({ ...view, x: view.x + (before.x - after.x) * view.scale, y: view.y + (before.y - after.y) * view.scale });

/** The smallest move that brings card `id` wholly into the window (with a margin), or `view` itself when it already is. */
export function viewFollowing(layout: TreeLayout, view: View, viewport: Size, id: string): View {
  const node = layout.nodes.find(candidate => candidate.id === id);
  if (node === undefined) return view;
  const fit = (start: number, length: number, offset: number, room: number): number => {
    const low = offset + start * view.scale;
    const high = low + length * view.scale;
    if (length * view.scale + 2 * MARGIN > room) return offset - (low - MARGIN);
    if (low < MARGIN) return offset + (MARGIN - low);
    if (high > room - MARGIN) return offset - (high - (room - MARGIN));
    return offset;
  };
  return {
    ...view,
    x: fit(node.x, CARD_W, view.x, viewport.width),
    y: fit(node.y, CARD_H, view.y, viewport.height),
  };
}
