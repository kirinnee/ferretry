/**
 * THE ROUND-SAFE GATE: content never leaves the inner rounded rectangle of the box it sits in.
 *
 * The owner's rule (r11-3 Themes gate line 3, then again 2026-11-25: "for high rounded, we need to take that into
 * consideration when writing — now its just looks buggy"): every surface is written for the HIGHEST rounding, not just
 * for the default. The theme owns two halves of that rule (`styles/tokens/base-style.css`, "ROUND-SAFE GEOMETRY"):
 *
 *   1. the radius a box really gets is CAPPED by `--radius-cap`, so a tall or multi-line box is never a stadium;
 *   2. the inline padding of a themed box GROWS with that radius (`--inset-round`), so text meets no curve.
 *
 * This file is the proof, geometric and not a human look. The pure `roundMisses` judges the boxes of a page read elsewhere: for every rounded box, every
 * piece of content inside it (a line of text, an image, a nested painted box such as a button) must have its four
 * corners inside the box's INNER rounded rectangle (the border box inset by its borders, with the used radii: the
 * computed radii scaled down together when two corners would overlap, as CSS does).
 *
 * In-flow content that is only PARTLY inside its box fails too, wherever it pokes out (a button 4px past a banner's left edge near
 * its bottom corner is the owner's bug, and a gate that skipped it passed green): an edge it crosses is a miss, as is a corner it
 * is past. Only content that sits outside the box altogether, or out of flow (absolute, fixed), or that a clipping or scrolling
 * box cuts (`overflow` other than `visible`, an ellipsis), is judged just where it sits inside.
 *
 * What it does not judge, on purpose: a box that paints nothing (no fill, border or shadow: it shows no curve), an inline phrase
 * that wraps over lines, content that sits outside the box altogether (a popover, an overflow: that is
 * the overflow checks' business), a box under 28px a side (a dot, a badge, a check mark), and a painted child or an
 * icon in a box that clips its content to its own curve (`overflow` other than `visible`); a line of TEXT is judged in
 * a clipping box too, because a clipped letter is still a cut-off letter.
 */

/** A corner's horizontal and vertical radius, in px. */
interface CornerRadius {
  readonly x: number;
  readonly y: number;
}

export interface Corners {
  readonly tl: CornerRadius;
  readonly tr: CornerRadius;
  readonly br: CornerRadius;
  readonly bl: CornerRadius;
}

export interface Rect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** One piece of content: a line of text, or a painted child. `radii` is the child's own rounding (a button's pill). */
interface RawLeaf {
  readonly what: string;
  readonly kind: 'text' | 'painted';
  readonly rect: Rect;
  readonly radii?: Corners;
  /**
   * True for content in the box's normal flow that nothing clips: it must stay inside the box altogether, so a part of it past
   * an EDGE is a miss too (the owner's bug: a button poking out of a banner's corner). False for an out-of-flow or clipped
   * piece (a popover, a badge, text a scroller cuts), which is judged only where it sits inside the box.
   */
  readonly inFlow?: boolean;
}

/** One rounded box, as the page reports it, with only the content that reaches one of its corner zones. */
export interface RawBox {
  readonly what: string;
  /** The padding box (the border box inset by its borders), in viewport px. */
  readonly inner: Rect;
  /** The border box, in viewport px: what in-flow content may not leave. */
  readonly outer?: Rect;
  /** The USED radii of the inner edge, in px (scaled, then reduced by the border widths). */
  readonly radii: Corners;
  readonly leaves: readonly RawLeaf[];
}

export interface RoundMiss {
  readonly box: string;
  readonly leaf: string;
  /** A corner the content is past the curve of, or the side of the box it pokes out of. */
  readonly corner: 'tl' | 'tr' | 'br' | 'bl' | 'left' | 'right' | 'top' | 'bottom';
  /** How far past the curve the corner of the content is, in px. */
  readonly outsideBy: number;
  readonly radius: string;
}

/** Sub-pixel layout noise is not a miss. */
const ROUND_TOLERANCE_PX = 0.75;
/** How far in-flow content may sit past its box's border edge before it is a protrusion (borders and sub-pixel rounding). */
const EDGE_TOLERANCE_PX = 1;

/**
 * How far a point is OUTSIDE the inner rounded rectangle, measured along the corner arc's radius, in px; 0 or less when
 * it is inside. Only the four corner zones can say "outside": everywhere else the rectangle is straight.
 */
export const outsideCurveBy = (x: number, y: number, rect: Rect, radii: Corners): number => {
  const zones = [
    {
      c: radii.tl,
      cx: rect.left + radii.tl.x,
      cy: rect.top + radii.tl.y,
      inX: x < rect.left + radii.tl.x,
      inY: y < rect.top + radii.tl.y,
    },
    {
      c: radii.tr,
      cx: rect.right - radii.tr.x,
      cy: rect.top + radii.tr.y,
      inX: x > rect.right - radii.tr.x,
      inY: y < rect.top + radii.tr.y,
    },
    {
      c: radii.br,
      cx: rect.right - radii.br.x,
      cy: rect.bottom - radii.br.y,
      inX: x > rect.right - radii.br.x,
      inY: y > rect.bottom - radii.br.y,
    },
    {
      c: radii.bl,
      cx: rect.left + radii.bl.x,
      cy: rect.bottom - radii.bl.y,
      inX: x < rect.left + radii.bl.x,
      inY: y > rect.bottom - radii.bl.y,
    },
  ];
  let worst = Number.NEGATIVE_INFINITY;
  for (const zone of zones) {
    if (!zone.inX || !zone.inY || zone.c.x <= 0 || zone.c.y <= 0) continue;
    // Normalised to a circle: distance from the arc's centre, in units of the horizontal radius.
    const dx = (x - zone.cx) / zone.c.x;
    const dy = (y - zone.cy) / zone.c.y;
    worst = Math.max(worst, (Math.hypot(dx, dy) - 1) * Math.min(zone.c.x, zone.c.y));
  }
  // A point in no corner zone is on a straight edge: inside as far as this check goes.
  return worst === Number.NEGATIVE_INFINITY ? 0 : worst;
};

const NAMES = ['tl', 'tr', 'br', 'bl'] as const;

/** The point of a painted child's corner that must be inside: the point of its own arc at 45 degrees, not its square corner. */
const cornerPoint = (
  rect: Rect,
  corner: (typeof NAMES)[number],
  own: CornerRadius | undefined,
): readonly [number, number] => {
  // 1 - cos(45 degrees): how far in from each edge the arc is at its middle.
  const k = 1 - Math.SQRT1_2;
  const dx = own === undefined ? 0 : own.x * k;
  const dy = own === undefined ? 0 : own.y * k;
  switch (corner) {
    case 'tl':
      return [rect.left + dx, rect.top + dy];
    case 'tr':
      return [rect.right - dx, rect.top + dy];
    case 'br':
      return [rect.right - dx, rect.bottom - dy];
    case 'bl':
      return [rect.left + dx, rect.bottom - dy];
  }
};

const describeRadius = (c: CornerRadius): string => `${Math.round(c.x * 10) / 10}x${Math.round(c.y * 10) / 10}px`;

/** Every corner of every piece of content that is past the curve of the box it sits in. Pure. */
export const roundMisses = (boxes: readonly RawBox[]): readonly RoundMiss[] => {
  const out: RoundMiss[] = [];
  for (const box of boxes) {
    for (const leaf of box.leaves) {
      if (leaf.inFlow === true && box.outer !== undefined) {
        const sides = [
          ['left', box.outer.left - leaf.rect.left],
          ['right', leaf.rect.right - box.outer.right],
          ['top', box.outer.top - leaf.rect.top],
          ['bottom', leaf.rect.bottom - box.outer.bottom],
        ] as const;
        for (const [side, past] of sides)
          if (past > EDGE_TOLERANCE_PX)
            out.push({
              box: box.what,
              leaf: leaf.what,
              corner: side,
              outsideBy: Math.round(past * 10) / 10,
              radius: describeRadius(box.radii.tl),
            });
      }
      for (const corner of NAMES) {
        const [x, y] = cornerPoint(leaf.rect, corner, leaf.radii?.[corner]);
        const past = outsideCurveBy(x, y, box.inner, box.radii);
        if (past > ROUND_TOLERANCE_PX)
          out.push({
            box: box.what,
            leaf: leaf.what,
            corner,
            outsideBy: Math.round(past * 10) / 10,
            radius: describeRadius(box.radii[corner]),
          });
      }
    }
  }
  return out;
};
