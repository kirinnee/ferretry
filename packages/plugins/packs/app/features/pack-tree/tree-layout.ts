/**
 * THE PACK TREE'S LAYOUT: a pure, left-to-right tidy tree of the cards that are OPEN. A card whose id is in `open` shows the
 * ferrets it started, to its right; a card that is not shows none, so a folded branch costs nothing to lay out or to draw. A leaf
 * takes the next free row, a parent sits centred on its children, a column is one depth. It knows nothing of React or the DOM,
 * so its geometry and every view rule below are unit tests, and the canvas only draws what it returns. Cards never overlap: two
 * in one column are at least `CARD_H + ROW_GAP` apart.
 */
import { type PackNode, toneOf } from '../../lib/pack-model.ts';

export const CARD_W = 256;
export const CARD_H = 100;
/** The gap between two columns holds the line and the fold button that sits on the card's right edge. */
export const COL_GAP = 44;
const ROW_GAP = 12;
export const PAD = 16;

export interface LaidNode {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly depth: number;
  /** A ferret above "you are here": a small chip, with no fold button. */
  readonly chip: boolean;
  /** The node that folds a long row of waiting ferrets into one chip ('+6 waiting'): a small node, the last child of its parent. */
  readonly more: boolean;
  readonly w: number;
  readonly h: number;
}

interface LaidLink {
  readonly from: string;
  readonly to: string;
  /** The tick from the parent's rail into the child's left edge: the arrowhead sits at its end. */
  readonly d: string;
}

/** From a parent's right edge, then down ONE rail that runs past every child it drew. */
interface LaidRail {
  readonly from: string;
  readonly d: string;
}

export interface TreeLayout {
  /** In tree order (a card, then everything under it, then its next brother): the order Tab walks them in. */
  readonly nodes: readonly LaidNode[];
  readonly links: readonly LaidLink[];
  readonly rails: readonly LaidRail[];
  readonly width: number;
  readonly height: number;
  /** How many cards the limit left out. */
  readonly cut: number;
}

const EMPTY: TreeLayout = { nodes: [], links: [], rails: [], width: 0, height: 0, cut: 0 };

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
        const more = nodes.get(child)?.more;
        // The node that folds the waiting ones stands for `count` ferrets, and never for one that needs you.
        // Open, the ferrets it folded are real nodes and count themselves; folded, it stands for them.
        below += more === undefined ? 1 + (under?.below ?? 0) : more.open === true ? 0 : more.count;
        if (more !== undefined) continue;
        const member = nodes.get(child)?.member;
        needsYou ||= (member !== undefined && toneOf(member) === 'needs') || under?.needsYou === true;
      }
      out.set(top.id, { below, needsYou });
    }
  }
  return out;
}

/** The ferrets ABOVE "you are here" are small chips, not cards: a name and a dot, nothing more. */
export const CHIP_W = 130;
export const CHIP_H = 36;
const CHIP_GAP = 36;

/** The ids from `root` down to `here` (both included), following the children in `nodes`; empty when `here` is not below `root`. */
export function pathTo(
  root: string | undefined,
  here: string | undefined,
  nodes: ReadonlyMap<string, PackNode>,
): readonly string[] {
  if (root === undefined || here === undefined || !nodes.has(root)) return [];
  const parentOf = new Map<string, string>();
  const queue = [root];
  for (let index = 0; index < queue.length; index += 1) {
    const id = queue[index] as string;
    for (const child of nodes.get(id)?.children ?? []) {
      if (child === root || parentOf.has(child) || !nodes.has(child)) continue;
      parentOf.set(child, id);
      queue.push(child);
    }
  }
  if (here !== root && !parentOf.has(here)) return [];
  const path = [here];
  for (let id = parentOf.get(here); id !== undefined; id = parentOf.get(id)) path.unshift(id);
  return path;
}

/** How the tree is drawn: ACROSS (children to the right of their parent) in a wide canvas, DOWN (children below it, indented) in a narrow one. */
export type Direction = 'across' | 'down';

/** A canvas narrower than this draws the tree downwards, like folders. */
export const DOWN_BELOW = 640;
/** What each level steps in by when the tree is drawn downwards. */
export const INDENT = 24;
const MAX_INDENT_LEVELS = 6;

/**
 * Lays out the tree under `root`, TOP-ALIGNED: a parent stands level with its FIRST child and the others go down from there, so
 * opening a branch only pushes cards DOWN and nothing above the pressed card moves. The children of a card are drawn only when
 * its id is in `open` ("you are here" and the chain above it are always open), and at most `limit` cards are drawn
 * (breadth-first, so the shallow ones win and a cut never leaves a card without the one it hangs from); `cut` says how many the
 * limit left out. The ferrets above `here` are chips, narrower and shorter, centred on the row of the card beside them.
 */
export function layoutTree(
  root: string | undefined,
  nodes: ReadonlyMap<string, PackNode>,
  open: ReadonlySet<string>,
  limit = Number.POSITIVE_INFINITY,
  here?: string,
  direction: Direction = 'across',
): TreeLayout {
  if (root === undefined || !nodes.has(root)) return EMPTY;
  const chain = pathTo(root, here, nodes);
  const chips = new Set(chain.slice(0, -1));
  const forced = new Set(chain);
  const shownKids = (id: string): readonly string[] =>
    open.has(id) || forced.has(id) ? (nodes.get(id)?.children ?? []) : [];
  const wanted = new Set<string>([root]);
  const queue: string[] = [root];
  for (let index = 0; index < queue.length; index += 1) {
    for (const child of shownKids(queue[index] as string)) {
      if (wanted.has(child) || !nodes.has(child)) continue;
      wanted.add(child);
      queue.push(child);
    }
  }
  const drawn = new Set(queue.slice(0, limit));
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
    } else slot.set(top.id, slot.get(children[0] as string) as number);
  }
  const isMore = (id: string): boolean => nodes.get(id)?.more !== undefined;
  if (direction === 'down')
    return downward(order, depthOf, chips, isMore, kids, wanted.size - drawn.size, depthOf.get(here ?? '') ?? 0);
  // A column is as wide as what stands in it: the chain above is chips, the rest cards.
  const columns = Math.max(...order.map(id => depthOf.get(id) ?? 0)) + 1;
  const colX: number[] = [];
  const colW = (depth: number): number => (depth < chips.size ? CHIP_W : CARD_W);
  for (let depth = 0, x = PAD; depth < columns; depth += 1) {
    colX.push(x);
    x += colW(depth) + (depth < chips.size ? CHIP_GAP : COL_GAP);
  }
  const laid = order.map((id): LaidNode => {
    const depth = depthOf.get(id) ?? 0;
    const chip = chips.has(id);
    const more = isMore(id);
    const small = chip || more;
    const row = PAD + (slot.get(id) ?? 0) * (CARD_H + ROW_GAP);
    return {
      id,
      depth,
      chip,
      more,
      w: small ? CHIP_W : CARD_W,
      h: small ? CHIP_H : CARD_H,
      x: colX[depth] as number,
      y: small ? row + (CARD_H - CHIP_H) / 2 : row,
    };
  });
  const at = new Map(laid.map(node => [node.id, node] as const));
  const links: LaidLink[] = [];
  const rails: LaidRail[] = [];
  for (const parent of laid) {
    const children = kids(parent.id)
      .map(child => at.get(child))
      .filter((child): child is LaidNode => child !== undefined);
    const first = children[0];
    const last = children[children.length - 1];
    if (first === undefined || last === undefined) continue;
    const x1 = parent.x + parent.w;
    const y1 = parent.y + parent.h / 2;
    const railX = Math.round((x1 + first.x) / 2);
    const yLast = last.y + last.h / 2;
    // Out of the parent's right edge, down ONE common rail, a short tick into each child (its arrowhead points at the child).
    rails.push({ from: parent.id, d: `M${x1} ${y1}H${railX}${yLast === y1 ? '' : `V${yLast}`}` });
    for (const child of children)
      links.push({ from: parent.id, to: child.id, d: `M${railX} ${child.y + child.h / 2}H${child.x - 1}` });
  }
  const right = Math.max(...laid.map(node => node.x + node.w));
  return {
    nodes: laid,
    links,
    rails,
    width: right + PAD,
    height: PAD * 2 + Math.max(0, nextSlot - 1) * (CARD_H + ROW_GAP) + CARD_H,
    cut: wanted.size - drawn.size,
  };
}

/**
 * THE SAME TREE DRAWN DOWNWARDS, for a narrow canvas: one card under the other in tree order, each level stepped in by `INDENT`, the
 * rail running down the left of a parent's children and a short tick into each card. The ferrets above are chips in the lines over
 * "you are here"; they and "you are here" stand at the left edge, NOT stepped in (the levels count from "you are here"), so the deepest
 * levels keep room on a 390 px screen.
 */
function downward(
  order: readonly string[],
  depthOf: ReadonlyMap<string, number>,
  chips: ReadonlySet<string>,
  isMore: (id: string) => boolean,
  kids: (id: string) => readonly string[],
  cut: number,
  hereDepth: number,
): TreeLayout {
  let cursor = PAD;
  const laid = order.map((id): LaidNode => {
    const depth = depthOf.get(id) ?? 0;
    const chip = chips.has(id);
    const more = isMore(id);
    const node: LaidNode = {
      id,
      depth,
      chip,
      more,
      w: chip || more ? CHIP_W : CARD_W,
      h: chip || more ? CHIP_H : CARD_H,
      x: PAD + Math.min(Math.max(0, depth - hereDepth), MAX_INDENT_LEVELS) * INDENT,
      y: cursor,
    };
    cursor += node.h + ROW_GAP;
    return node;
  });
  const at = new Map(laid.map(node => [node.id, node] as const));
  const links: LaidLink[] = [];
  const rails: LaidRail[] = [];
  for (const parent of laid) {
    const children = kids(parent.id)
      .map(child => at.get(child))
      .filter((child): child is LaidNode => child !== undefined);
    const last = children[children.length - 1];
    if (last === undefined) continue;
    const railX = parent.x + INDENT / 2;
    // A child that stands as far left as its parent (the chain of ferrets above, then "you are here"): an arrow straight down into it.
    const stepped = children.filter(child => child.x > railX);
    if (stepped.length > 0)
      rails.push({ from: parent.id, d: `M${railX} ${parent.y + parent.h}V${last.y + last.h / 2}` });
    for (const child of children)
      links.push({
        from: parent.id,
        to: child.id,
        d:
          child.x > railX
            ? `M${railX} ${child.y + child.h / 2}H${child.x - 1}`
            : `M${railX} ${parent.y + parent.h}V${child.y - 1}`,
      });
  }
  return {
    nodes: laid,
    links,
    rails,
    width: Math.max(...laid.map(node => node.x + node.w)) + PAD,
    height: cursor - ROW_GAP + PAD,
    cut,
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
/** "Fit all" never goes below this: a name is 13 px at life size, and 9 px on the screen is the least that reads. Below it Fit all stops and shows the TOP of the tree. */
export const FIT_MIN_SCALE = 0.7;
/** A tree opens at life size at least (12 px text is 12 px on the screen), so a card is readable at once. */
export const READ_SCALE = 1;
export const MAX_SCALE = 1.6;

const clampScale = (scale: number): number => Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));

/** The view that shows the whole layout inside `viewport`, centred, never larger than life (1). */
export function fitView(layout: TreeLayout, viewport: Size): View {
  if (layout.width === 0 || viewport.width <= 0 || viewport.height <= 0) return { x: 0, y: 0, scale: 1 };
  const whole = Math.min(1, viewport.width / layout.width, viewport.height / layout.height);
  const scale = clampScale(Math.max(whole, FIT_MIN_SCALE));
  return {
    scale,
    x: Math.round(Math.max(0, (viewport.width - layout.width * scale) / 2)),
    // Too many to fit at a readable size: the top of the tree, not its middle.
    y: whole < FIT_MIN_SCALE ? 0 : Math.round(Math.max(0, (viewport.height - layout.height * scale) / 2)),
  };
}

/** The space kept between a card and the window's edge when the view moves to it. */
const MARGIN = 16;

/**
 * The view a tree OPENS at (and "Back to You are here" returns to): the whole tree when it fits at life size, else life size on
 * the asked ferret (`hereId`), in the middle of the window's height, and sideways so that it AND the ferret that started it are in
 * view: "you are here" AND its first child, whole; and as many of the ferrets above as then fit (the topmost one's left edge at the
 * window's left edge when everything fits, else the first child's right edge at the window's right edge, so the ferrets above slide out
 * at the LEFT and never the children at the right). "You are here" itself is never pushed out at the left.
 */
export function openView(
  layout: TreeLayout,
  viewport: Size,
  hereId: string | undefined,
  direction: Direction = 'across',
): View {
  const whole = fitView(layout, viewport);
  if (whole.scale >= READ_SCALE) return whole;
  const lead = layout.nodes.find(node => node.id === hereId);
  const scale = READ_SCALE;
  if (direction === 'down') {
    // Downwards: from the top, so the chips over "you are here" show, unless "you are here" and two more would then not fit; then it
    // stands at the top and the chips are a drag above.
    const rows = lead === undefined ? 0 : lead.y + 3 * (CARD_H + ROW_GAP);
    return {
      scale,
      x: 0,
      y: lead === undefined || rows * scale <= viewport.height ? 0 : Math.round(-(lead.y - PAD) * scale),
    };
  }
  return {
    scale,
    x: Math.round(openX(layout, viewport.width, lead, scale)),
    // TOP-ALIGNED: the row of "you are here" is the first row in view, and the ferret that needs you stands beside it.
    y: Math.round(lead === undefined ? 0 : -(lead.y - PAD) * scale),
  };
}

function openX(layout: TreeLayout, width: number, lead: LaidNode | undefined, scale: number): number {
  if (layout.width * scale <= width) return Math.max(0, (width - layout.width * scale) / 2);
  if (lead === undefined) return 0;
  let top = lead;
  for (;;) {
    const up = layout.nodes.find(node => node.id === layout.links.find(link => link.to === top.id)?.from);
    if (up === undefined) break;
    top = up;
  }
  const firstChild = layout.nodes.find(node => node.id === layout.links.find(link => link.from === lead.id)?.to);
  const right = (firstChild ?? lead).x + (firstChild ?? lead).w;
  const everything = MARGIN - top.x * scale;
  const slid = width - MARGIN - right * scale;
  return Math.max((right - top.x) * scale + 2 * MARGIN <= width ? everything : slid, MARGIN - lead.x * scale);
}

/** Zooms by `factor` keeping the layout point under `anchor` (viewport coordinates) where it is. */
export function zoomAt(view: View, anchor: { readonly x: number; readonly y: number }, factor: number): View {
  const scale = clampScale(view.scale * factor);
  const ratio = scale / view.scale;
  return { scale, x: anchor.x - (anchor.x - view.x) * ratio, y: anchor.y - (anchor.y - view.y) * ratio };
}

export const panBy = (view: View, dx: number, dy: number): View => ({ ...view, x: view.x + dx, y: view.y + dy });

/** How much of a card must stand inside the window, each way, for the tree not to be lost: a real piece, not a pixel. */
export const MIN_VISIBLE = 48;

/** Whether any card of `layout` shows at least a real piece (`MIN_VISIBLE` px each way, or all of a smaller card) at `view`. */
export function cardInView(layout: TreeLayout, view: View, viewport: Size): boolean {
  const overlap = (start: number, length: number, offset: number, room: number): number =>
    Math.min(offset + (start + length) * view.scale, room) - Math.max(offset + start * view.scale, 0);
  return layout.nodes.some(
    node =>
      overlap(node.x, node.w, view.x, viewport.width) >= Math.min(MIN_VISIBLE, node.w * view.scale) &&
      overlap(node.y, node.h, view.y, viewport.height) >= Math.min(MIN_VISIBLE, node.h * view.scale),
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
  return { ...view, x: fit(node.x, node.w, view.x, viewport.width), y: fit(node.y, node.h, view.y, viewport.height) };
}

/**
 * After a branch opens: the view moves just far enough that its FIRST child is wholly on screen, and no farther. The card that
 * was pressed (`keepId`) stays on screen too, whole, with a margin at its left; when both do not fit side by side it stays whole anyway.
 */
export function viewRevealing(layout: TreeLayout, view: View, viewport: Size, id: string, keepId: string): View {
  const child = layout.nodes.find(candidate => candidate.id === id);
  const keep = layout.nodes.find(candidate => candidate.id === keepId);
  const followed = viewFollowing(layout, view, viewport, id);
  if (child === undefined || keep === undefined) return followed;
  const span = (child.x + child.w - keep.x) * view.scale + 2 * MARGIN;
  // Both do not fit (a narrow window, a deep level): the pressed card stays WHOLE at the left edge, and the child as far as it shows.
  if (span > viewport.width) return { ...followed, x: MARGIN - keep.x * view.scale };
  // The pressed card's left edge must stay in (x at least this), and the child's right edge must come in (x at most that).
  const least = MARGIN - keep.x * view.scale;
  const most = viewport.width - MARGIN - (child.x + child.w) * view.scale;
  return { ...followed, x: Math.max(least, Math.min(most, view.x)) };
}
