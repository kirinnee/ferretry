/**
 * THE PACK TREE'S LAYOUT: a pure, top-down tree of the cards that are OPEN. "You are here" stands under the ferrets above it, and its
 * helpers in a grid of columns under it (as many as the canvas width holds; one column is the phone's folder form); a card whose id
 * is in `open` shows the ferrets it started BELOW it, stepped in; a card that is not shows none, so a folded branch costs nothing to
 * lay out or to draw. It knows nothing of React or the DOM, so its geometry and every view rule below are unit tests, and the canvas
 * only draws what it returns. Cards never overlap, and opening a branch only pushes what is below it further down.
 */
import { type PackNode, toneOf } from '../../lib/pack-model.ts';

export const CARD_W = 256;
export const CARD_H = 100;
/** The gap between two columns holds the line and the fold button that sits on the card's right edge. */
export const COL_GAP = 24;
const ROW_GAP = 12;
export const PAD = 16;

interface LaidNode {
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
  /** In the grid under "you are here": the column and the row of the helper this card hangs from (itself or an ancestor). */
  readonly col?: number;
  readonly row?: number;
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
  /** How many columns of helpers stand under "you are here" (1: the phone's folder form). */
  readonly columns: number;
  /** How many cards the limit left out. */
  readonly cut: number;
}

const EMPTY: TreeLayout = { nodes: [], links: [], rails: [], width: 0, height: 0, columns: 1, cut: 0 };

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

/** What each level steps in by when the tree is drawn downwards. */
export const INDENT = 32;
const MAX_INDENT_LEVELS = 6;
/** A card never gets narrower than this when it is stepped in. */
const MIN_CARD_W = 160;
/** In the grid a card steps in at most this many levels (a level 3 card is already at the minimum width and ends at the column's edge). */
const GRID_INDENT_LEVELS = 3;
/** A stepped-in card keeps the right edge of its column: it starts `INDENT` further in per level and so is that much narrower. */
const cardWidth = (level: number, base = CARD_W): number =>
  Math.max(MIN_CARD_W, base - Math.min(level, MAX_INDENT_LEVELS) * INDENT);
/** One column is as wide as the canvas allows, up to this, so a phone's cards have room for the whole of line four. */
const ONE_COLUMN_MAX_W = 320;
/** Where the rail leaves a card, from its left edge: the +N/− hangs under the card at this x. */
const RAIL_X = 24;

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
  /** The width the canvas has: it decides how many columns of helpers there are (one on a phone). */
  width = 0,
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
  const depthOf = new Map<string, number>([[root, 0]]);
  const order: string[] = [];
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
  }
  const isMore = (id: string): boolean => nodes.get(id)?.more !== undefined;
  const foldable = (id: string): boolean => (nodes.get(id)?.children.length ?? 0) > 0 && !chips.has(id);
  return arranged(order, depthOf, chips, isMore, kids, wanted.size - drawn.size, here ?? root, width, foldable);
}

/** The gap between two columns of the grid (the cards' own padding holds the line and the fold button). */
const GRID_GAP = 24;
/** Between a card and the row of cards under it: room for the rail and an arrowhead. A card with ferrets under it has the +N/− hanging under it. */
const RAIL_ROOM = 28;
/** Between two rows of the grid: the +N/− hanging under the row above, then the next rail. */
const ROW_ROOM = 52;
const gapUnder = (hasKids: boolean): number => (hasKids ? RAIL_ROOM : ROW_GAP);

/**
 * THE ONE LAYOUT, all sizes: the ferrets above as chips one under the other, then "you are here", and under it its helpers in a GRID,
 * as many columns as fit `width` (one column is the phone's folder form). A helper that is open shows what it started BELOW it, in its
 * own column, stepped in by `INDENT`, so opening only makes its row higher and pushes the rows under it down. More helpers than
 * columns wrap into the next row; a trunk down the left margin joins the rows' rails.
 */
function arranged(
  order: readonly string[],
  depthOf: ReadonlyMap<string, number>,
  chips: ReadonlySet<string>,
  isMore: (id: string) => boolean,
  kids: (id: string) => readonly string[],
  cut: number,
  hereId: string,
  width: number,
  foldable: (id: string) => boolean,
): TreeLayout {
  const hereDepth = depthOf.get(hereId) ?? 0;
  const blocks = kids(hereId);
  // The column is always as wide as a card: how many columns there are depends on the canvas width only, never on what is open.
  const pitch = CARD_W + GRID_GAP;
  const fit = Math.floor((width - 2 * PAD + GRID_GAP) / pitch);
  if (fit <= 1) {
    const column = Math.min(ONE_COLUMN_MAX_W, Math.max(CARD_W, width - 2 * PAD));
    return downward(order, depthOf, chips, isMore, kids, cut, hereDepth, foldable, column);
  }
  const cols = Math.max(1, Math.min(fit, blocks.length));
  const cx = PAD + ((cols - 1) * pitch + CARD_W) / 2;
  const laid: LaidNode[] = [];
  const links: LaidLink[] = [];
  const rails: LaidRail[] = [];
  let y = PAD;
  const chain = order.filter(id => chips.has(id));
  const stand = (
    id: string,
    x: number,
    top: number,
    depth: number,
    small: boolean,
    wide = CARD_W,
    cell?: { col: number; row: number },
  ): LaidNode => {
    const node: LaidNode = {
      id,
      depth,
      chip: chips.has(id),
      more: isMore(id),
      w: small ? CHIP_W : wide,
      h: small ? CHIP_H : CARD_H,
      x,
      y: top,
      ...cell,
    };
    laid.push(node);
    return node;
  };
  const column = (list: readonly LaidNode[]): void => {
    for (let index = 1; index < list.length; index += 1) {
      const above = list[index - 1] as LaidNode;
      const below = list[index] as LaidNode;
      links.push({ from: above.id, to: below.id, d: `M${cx} ${above.y + above.h}V${below.y - 1}` });
    }
  };
  const standing: LaidNode[] = [];
  for (const id of chain) {
    const node = stand(id, cx - CHIP_W / 2, y, depthOf.get(id) ?? 0, true);
    standing.push(node);
    y += node.h + ROW_GAP;
  }
  const hereNode = stand(hereId, cx - CARD_W / 2, y, hereDepth, false);
  standing.push(hereNode);
  column(standing);
  const rowCount = Math.ceil(blocks.length / cols);
  const trunkX = PAD / 2;
  const railYs: number[] = [];
  let top = hereNode.y + hereNode.h + RAIL_ROOM;
  const heads: LaidNode[][] = [];
  const inside: LaidNode[] = [];
  for (let row = 0; row < rowCount; row += 1) {
    // The first rail is half way between "you are here" and the row; later ones stand just over their row, clear of the +N/− that hangs
    // under the cards of the row above.
    railYs.push(row === 0 ? top - RAIL_ROOM / 2 : top - 14);
    const heads_: LaidNode[] = [];
    let tallest = 0;
    blocks.slice(row * cols, (row + 1) * cols).forEach((blockId, col) => {
      const x0 = PAD + col * pitch;
      let at = top;
      let gap = ROW_GAP;
      const walk = [{ id: blockId, rel: 0 }];
      while (walk.length > 0) {
        const { id, rel } = walk.pop() as { id: string; rel: number };
        const node = stand(
          id,
          x0 + Math.min(rel, GRID_INDENT_LEVELS) * INDENT,
          at,
          depthOf.get(id) ?? 0,
          isMore(id),
          cardWidth(rel),
          { col, row },
        );
        if (rel === 0) heads_.push(node);
        else inside.push(node);
        gap = gapUnder(foldable(id) && !node.more);
        at += node.h + gap;
        for (const child of [...kids(id)].reverse()) walk.push({ id: child, rel: rel + 1 });
      }
      tallest = Math.max(tallest, at - gap - top);
    });
    heads.push(heads_);
    top += tallest + ROW_ROOM;
  }
  // The rails: one stub under "you are here", one rail per row, a trunk down the left margin when there is more than one row.
  const hx = cx;
  const hereBottom = hereNode.y + hereNode.h;
  heads.forEach((row, index) => {
    const railY = railYs[index] as number;
    const centres = row.map(node => node.x + node.w / 2);
    const left = rowCount > 1 ? trunkX : Math.min(hx, ...centres);
    const right = Math.max(hx * (index === 0 ? 1 : 0), ...centres);
    const stub = index === 0 ? `M${hx} ${hereBottom}V${railY}` : '';
    rails.push({ from: hereId, d: `${stub}M${left} ${railY}H${right}` });
    for (const node of row)
      links.push({ from: hereId, to: node.id, d: `M${node.x + node.w / 2} ${railY}V${node.y - 1}` });
  });
  if (rowCount > 1) rails.push({ from: hereId, d: `M${trunkX} ${railYs[0]}V${railYs[rowCount - 1]}` });
  // Inside a block: the phone's folder form, a rail 12 px in from the parent's left edge and a tick into each child.
  const at = new Map(laid.map(node => [node.id, node] as const));
  for (const parent of [...heads.flat(), ...inside]) {
    const children = kids(parent.id)
      .map(child => at.get(child))
      .filter((child): child is LaidNode => child !== undefined);
    const last = children[children.length - 1];
    if (last === undefined) continue;
    const railX = parent.x + RAIL_X;
    rails.push({ from: parent.id, d: `M${railX} ${parent.y + parent.h}V${last.y + last.h / 2}` });
    for (const child of children)
      links.push({ from: parent.id, to: child.id, d: `M${railX} ${child.y + child.h / 2}H${child.x - 1}` });
  }
  return {
    nodes: laid,
    links,
    rails,
    columns: cols,
    width: Math.max(...laid.map(node => node.x + node.w)) + PAD,
    height: (blocks.length === 0 ? hereBottom : top - ROW_ROOM) + PAD,
    cut,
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
  foldable: (id: string) => boolean,
  column: number,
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
      w: chip || more ? CHIP_W : cardWidth(Math.max(0, depth - hereDepth), column),
      h: chip || more ? CHIP_H : CARD_H,
      x: PAD + Math.min(Math.max(0, depth - hereDepth), MAX_INDENT_LEVELS) * INDENT,
      y: cursor,
    };
    cursor += node.h + gapUnder(foldable(id) && !more);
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
    const railX = parent.x + RAIL_X;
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
    height:
      cursor -
      gapUnder(foldable(order[order.length - 1] as string) && !isMore(order[order.length - 1] as string)) +
      PAD,
    columns: 1,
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
 * The view a tree OPENS at (and "Back to You are here" returns to): the whole tree when it fits at life size, else life size from
 * the top, so the chips over "you are here" show — unless "you are here" and a row of helpers would then not fit; then it stands at the
 * top and the chips are a drag above. A grid narrower than the window is centred; one column stands at the left edge.
 */
export function openView(layout: TreeLayout, viewport: Size, hereId: string | undefined): View {
  const whole = fitView(layout, viewport);
  if (whole.scale >= READ_SCALE) return whole;
  const lead = layout.nodes.find(node => node.id === hereId);
  const scale = READ_SCALE;
  const rows = lead === undefined ? 0 : lead.y + CARD_H + RAIL_ROOM + CARD_H + 16;
  return {
    scale,
    x: layout.columns > 1 ? Math.round(Math.max(0, (viewport.width - layout.width * scale) / 2)) : 0,
    y: lead === undefined || rows * scale <= viewport.height ? 0 : Math.round(-(lead.y - PAD) * scale),
  };
}

/** Zooms by `factor` keeping the layout point under `anchor` (viewport coordinates) where it is. */
export function zoomAt(view: View, anchor: { readonly x: number; readonly y: number }, factor: number): View {
  const scale = clampScale(view.scale * factor);
  const ratio = scale / view.scale;
  return { scale, x: anchor.x - (anchor.x - view.x) * ratio, y: anchor.y - (anchor.y - view.y) * ratio };
}

export const panBy = (view: View, dx: number, dy: number): View => ({ ...view, x: view.x + dx, y: view.y + dy });

/** How much of a card must stand inside the window, each way, for the tree not to be lost: a real piece, not a pixel. */
const MIN_VISIBLE = 48;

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

/**
 * The card in the next column (`step` +1 right, -1 left) of the same grid row, level with this one as far as it can be: the arrow
 * keys' "neighbour". Nothing for the chips, "you are here" and a one-column layout, and nothing past the last column.
 */
export function neighbourColumn(layout: TreeLayout, id: string, step: 1 | -1): string | undefined {
  const node = layout.nodes.find(candidate => candidate.id === id);
  if (node === undefined || node.col === undefined || node.row === undefined) return undefined;
  let best: LaidNode | undefined;
  for (const other of layout.nodes) {
    if (other.row !== node.row || other.col !== node.col + step) continue;
    if (best === undefined || Math.abs(other.y - node.y) < Math.abs(best.y - node.y)) best = other;
  }
  return best?.id;
}

/**
 * The order of everyone's children kept as it was first seen for as long as `steady` (a branch or the details are open), so a read
 * that moves someone to "needs you" does not make cards change row and column under the reader: a new child goes last, one that is gone
 * is dropped, the node that folds the waiting ferrets stays last. `kept` is the memory; it is cleared when nothing is steady.
 */
export function steadyOrder(
  nodes: ReadonlyMap<string, PackNode>,
  kept: Map<string, readonly string[]>,
  steady: boolean,
): ReadonlyMap<string, PackNode> {
  if (!steady) {
    kept.clear();
    return nodes;
  }
  let next: Map<string, PackNode> | undefined;
  for (const [id, node] of nodes) {
    const before = kept.get(id);
    if (before === undefined) {
      kept.set(id, node.children);
      continue;
    }
    const now = new Set(node.children);
    const known = new Set(before);
    const merged = [...before.filter(child => now.has(child)), ...node.children.filter(child => !known.has(child))];
    const isMore = (child: string): boolean => nodes.get(child)?.more !== undefined;
    const order = [...merged.filter(child => !isMore(child)), ...merged.filter(isMore)];
    kept.set(id, order);
    if (order.some((child, index) => child !== node.children[index])) {
      next ??= new Map(nodes);
      next.set(id, { ...node, children: order });
    }
  }
  return next ?? nodes;
}
