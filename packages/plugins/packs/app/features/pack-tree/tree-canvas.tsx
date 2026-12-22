/**
 * THE PACK AS A TREE ON A CANVAS: node cards joined by curves, left to right. It pans (drag, or the arrow keys) and zooms
 * (Ctrl/⌘ + wheel, the buttons, or + and −) and "Fit" shows the whole tree, so a pack of sixty reads as well as one of
 * five. On a touch screen ONE finger is the page's own scroll and TWO fingers pan and zoom the tree (the buttons do the same),
 * so a 520 px canvas never traps a thumb; a mouse or pen still drags to pan. It draws at most `limit` nodes and says how many it left out. Hovering or focusing a card shows what that ferret
 * last reported; clicking opens its chat. The geometry is `tree-layout.ts`; this file only draws it.
 */
import { type PointerEvent, type WheelEvent, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { PackRow, PackSelfRow } from '../../../contract/index.ts';
import { type PackNode, heldBack } from '../../lib/pack-model.ts';
import {
  claimsTouches,
  GESTURE_TAIL_MS,
  isCanvasTouch,
  type Pair,
  type Point,
  twoFingerStep,
} from '../../lib/touch-gesture.ts';
import { relativeTime, Button } from '../../ui.ts';
import { NodeCard } from './node-card.tsx';
import { fitView, layoutTree, NODE_H, NODE_W, openView, panBy, type View, zoomAt } from './tree-layout.ts';

type Member = PackRow | PackSelfRow;

const KEY_PAN = 64;
/** Half the width a tip may take, so it can be kept inside the canvas. */
const TIP_HALF = 130;

export function TreeCanvas({
  root,
  here = root,
  nodes,
  limit,
  nowMs,
  onOpen,
  height = 340,
}: {
  /** Where the drawing starts: the oldest ferret above the asked one, else the asked ferret. */
  readonly root: string | undefined;
  /** The asked ferret, "you are here": the view opens on it. Defaults to `root`. */
  readonly here?: string | undefined;
  readonly nodes: ReadonlyMap<string, PackNode>;
  readonly limit: number;
  readonly nowMs: number;
  readonly onOpen: (id: string) => void;
  readonly height?: number;
}) {
  const layout = useMemo(() => layoutTree(root, nodes, limit), [root, nodes, limit]);
  const frame = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
  const [tip, setTip] = useState<string | undefined>(undefined);
  const drag = useRef<{ x: number; y: number } | undefined>(undefined);
  const touches = useRef(new Map<number, Point>());
  /** When the last two-finger gesture ended (infinity while one is going on): a tap on a card inside its tail is not a tap. */
  const gestured = useRef(Number.NEGATIVE_INFINITY);
  const open = useCallback(
    (id: string): void => {
      if (performance.now() - gestured.current < GESTURE_TAIL_MS) return;
      onOpen(id);
    },
    [onOpen],
  );
  const tipId = useId();
  // An id with colons (React's) is a poor fragment in `url(#…)`: keep letters and digits.
  const arrowId = `fy-pk-arrow-${tipId.replace(/[^a-zA-Z0-9]/gu, '')}`;
  /** The name of the ferret that started `id`, when the table names it: a card says so in words, not only by its arrow. */
  const startedByName = (id: string): string | undefined => {
    const parent = (nodes.get(id)?.member as Member | undefined)?.parent;
    return parent === undefined ? undefined : (nodes.get(parent)?.member as Member | undefined)?.name;
  };
  const fitted = useRef(false);
  const size = useCallback((): { width: number; height: number } => {
    const box = frame.current?.getBoundingClientRect();
    return { width: box?.width ?? 0, height: box?.height ?? height };
  }, [height]);
  const fit = useCallback(() => setView(fitView(layout, size())), [layout, size]);
  // Open once when the tree first has a size (whole if it reads, else at a readable size on the lead); later refreshes keep
  // wherever the reader panned or zoomed to.
  useEffect(() => {
    if (fitted.current || layout.nodes.length === 0) return;
    fitted.current = true;
    setView(openView(layout, size(), here));
  }, [layout, size, here]);
  const middle = (): { x: number; y: number } => {
    const box = size();
    return { x: box.width / 2, y: box.height / 2 };
  };
  const onWheel = (event: WheelEvent): void => {
    const box = frame.current?.getBoundingClientRect();
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      const anchor = { x: event.clientX - (box?.left ?? 0), y: event.clientY - (box?.top ?? 0) };
      setView(current => zoomAt(current, anchor, event.deltaY < 0 ? 1.1 : 1 / 1.1));
      return;
    }
    setView(current => panBy(current, -event.deltaX, -event.deltaY));
  };
  // One finger is the page's scroll and is never read; a second one starts the gesture. The browser is told to leave the
  // gesture to us by cancelling the moves of two fingers (a listener that is not passive: React's are) — by the SAME rule that
  // decides which fingers are tracked (`isCanvasTouch`), so a gesture that starts on a card is followed, not just swallowed.
  useEffect(() => {
    const element = frame.current;
    if (element === null) return undefined;
    const hold = (event: TouchEvent): void => {
      if (claimsTouches(event.touches) && event.cancelable) event.preventDefault();
    };
    element.addEventListener('touchmove', hold, { passive: false });
    return () => element.removeEventListener('touchmove', hold);
  }, []);
  const fingers = (): Pair | undefined => {
    const [first, second] = [...touches.current.values()];
    return first === undefined || second === undefined || touches.current.size !== 2 ? undefined : [first, second];
  };
  const onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') {
      if (isCanvasTouch(event.target)) touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      return;
    }
    // A mouse drags the empty canvas; on a card or a control it clicks.
    if ((event.target as HTMLElement).closest('[data-pack-node],[data-pack-control]') !== null) return;
    drag.current = { x: event.clientX, y: event.clientY };
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType === 'touch') {
      const before = fingers();
      if (!touches.current.has(event.pointerId)) return;
      touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      const after = fingers();
      if (before === undefined || after === undefined) return;
      gestured.current = Number.POSITIVE_INFINITY;
      const box = frame.current?.getBoundingClientRect();
      const step = twoFingerStep(before, after);
      const anchor = { x: step.anchor.x - (box?.left ?? 0), y: step.anchor.y - (box?.top ?? 0) };
      setView(current => zoomAt(panBy(current, step.dx, step.dy), anchor, step.factor));
      return;
    }
    const from = drag.current;
    if (from === undefined) return;
    drag.current = { x: event.clientX, y: event.clientY };
    setView(current => panBy(current, event.clientX - from.x, event.clientY - from.y));
  };
  const endDrag = (event: PointerEvent): void => {
    touches.current.delete(event.pointerId);
    if (gestured.current === Number.POSITIVE_INFINITY && touches.current.size === 0)
      gestured.current = performance.now();
    drag.current = undefined;
  };
  const tipped = tip === undefined ? undefined : (nodes.get(tip)?.member as Member | undefined);
  const placed = tip === undefined ? undefined : layout.nodes.find(node => node.id === tip);
  // The tip sits under its card, or above it when the card is in the lower half, and never leaves the canvas sideways.
  const frameWidth = frame.current?.getBoundingClientRect().width ?? 0;
  const cardTop = placed === undefined ? 0 : view.y + placed.y * view.scale;
  const cardBottom = placed === undefined ? 0 : view.y + (placed.y + NODE_H) * view.scale;
  const above = cardTop > height / 2;
  // Left-aligned with its card, so it falls under the card's own column and not across the cards beside it.
  const cardLeft = placed === undefined ? 0 : view.x + placed.x * view.scale;
  const left = frameWidth > 0 ? Math.min(Math.max(cardLeft, 0), Math.max(0, frameWidth - 2 * TIP_HALF)) : cardLeft;
  const top = above ? cardTop - 6 : cardBottom + 6;
  const note = heldBack(layout.nodes.length, nodes.size, 'ferrets');
  return (
    <div className="fy-pk-canvas-wrap">
      <div
        aria-label="Pack tree. Drag with a mouse or use two fingers to pan, Ctrl or ⌘ and scroll or two fingers to zoom, arrow keys to pan, plus and minus to zoom, 0 to fit."
        className="fy-pk-canvas"
        data-pack-canvas=""
        data-scale={view.scale.toFixed(2)}
        onKeyDown={event => {
          const pan = {
            ArrowLeft: [KEY_PAN, 0],
            ArrowRight: [-KEY_PAN, 0],
            ArrowUp: [0, KEY_PAN],
            ArrowDown: [0, -KEY_PAN],
          }[event.key];
          if (pan !== undefined) setView(current => panBy(current, pan[0] as number, pan[1] as number));
          else if (event.key === '+' || event.key === '=') setView(current => zoomAt(current, middle(), 1.2));
          else if (event.key === '-') setView(current => zoomAt(current, middle(), 1 / 1.2));
          else if (event.key === '0') fit();
          else return;
          event.preventDefault();
        }}
        onPointerCancel={endDrag}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onWheel={onWheel}
        ref={frame}
        role="application"
        style={{ height }}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: a pan and zoom surface with its own arrow-key handling
        tabIndex={0}
      >
        <div
          className="fy-pk-layer"
          style={{
            width: layout.width,
            height: layout.height,
            transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
          }}
        >
          <svg aria-hidden="true" className="fy-pk-links" height={layout.height} width={layout.width}>
            <defs>
              <marker
                id={arrowId}
                markerHeight="8"
                markerUnits="userSpaceOnUse"
                markerWidth="10"
                orient="auto"
                refX="9"
                refY="4"
              >
                <path className="fy-pk-arrow" d="M0 0L10 4L0 8z" />
              </marker>
            </defs>
            {layout.links.map(link => (
              <path d={link.d} key={`${link.from}-${link.to}`} markerEnd={`url(#${arrowId})`} />
            ))}
          </svg>
          {layout.nodes.map(node => {
            const member = nodes.get(node.id)?.member;
            return member === undefined ? null : (
              <NodeCard
                key={node.id}
                member={member}
                onOpen={open}
                describedBy={node.id === tip && tipped?.last !== undefined ? tipId : undefined}
                onTip={setTip}
                root={node.id === here}
                startedBy={startedByName(node.id)}
                style={{ left: node.x, top: node.y, width: NODE_W, height: NODE_H }}
              />
            );
          })}
        </div>
        {tipped?.last === undefined ? null : (
          <div
            className="fy-pk-tip"
            data-pack-tip=""
            id={tipId}
            role="tooltip"
            style={{ left, top, transform: above ? 'translateY(-100%)' : undefined }}
          >
            <div className="fy-pk-tip-h">
              {tipped.name} · last report · {relativeTime(tipped.last.at, nowMs)}
            </div>
            {tipped.last.text}
          </div>
        )}
        <div className="fy-pk-controls" data-pack-control="">
          <Button
            aria-label="Zoom out"
            onClick={() => setView(current => zoomAt(current, middle(), 1 / 1.2))}
            size="sm"
            variant="quiet"
          >
            −
          </Button>
          <Button
            aria-label="Zoom in"
            onClick={() => setView(current => zoomAt(current, middle(), 1.2))}
            size="sm"
            variant="quiet"
          >
            +
          </Button>
          <Button onClick={fit} size="sm" variant="quiet">
            Fit
          </Button>
        </div>
      </div>
      <p className="fy-pk-hint" data-pack-legend="">
        Arrow → = "started" (from the ferret that started it to the one it started) · underline = context used (now for
        a ferret at work, at the end for a finished one) · tap a ferret → its chat · hover → last report · mouse: drag
        to pan, Ctrl or ⌘ + scroll to zoom · touch: one finger scrolls the page, two pan and zoom
      </p>
      {note === undefined ? null : (
        <p className="fy-pk-note" data-pack-held="canvas">
          {note} on the canvas: it draws the {layout.nodes.length} nearest the lead. The list and the ledger have the
          rest.
        </p>
      )}
    </div>
  );
}
