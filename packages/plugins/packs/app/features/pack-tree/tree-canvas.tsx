/**
 * THE PACK AS ONE TREE ON A CANVAS: cards joined by curves, left to right; the ferrets above on the left, "you are here", the
 * ferrets it started to the right. A card is the page's own (`renderCard`): the canvas draws the lines, the fold button on each
 * card's right edge ("+4" = everyone below; "−" once open), moving, zoom and focus, and knows nothing of what stands on a card.
 *
 * MOVING. A mouse drags from anywhere, a card included (more than 4 px is a drag, less is a press that selects the card); one
 * finger does the same, two fingers zoom. The PLAIN WHEEL SCROLLS THE PAGE, also over the canvas; Ctrl/⌘ + wheel (a trackpad
 * pinch is one) zooms at the pointer. When the tree fits the window's height, up and down belong to the page (`touch-action:
 * pan-y`). The tree cannot be lost (`keepInView`), and "Back to You are here" returns to the opening view.
 *
 * FOLDING keeps the pressed card where it is on the screen; the cards that appear slide out of it (CSS, not with reduced motion).
 *
 * KEYBOARD AND READERS. The canvas is a `tree`; each card a `treeitem` (level, expanded, "started by") and a tab stop, in tree
 * order, and the view follows the focus. Enter selects, → opens, ← folds (or goes to the card it hangs from), ↑ ↓ move, + − 0 zoom.
 */
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { PackRow, PackSelfRow } from '../../../contract/index.ts';
import { type PackNode, heldBack } from '../../lib/pack-model.ts';
import { isDrag, type Pair, type Point, twoFingerStep } from '../../lib/touch-gesture.ts';
import { Button } from '../../ui.ts';
import {
  belowOf,
  cardInView,
  fitView,
  holdCard,
  keepInView,
  layoutTree,
  neighbourColumn,
  openView,
  pathTo,
  steadyOrder,
  type Size,
  type View,
  viewFollowing,
  viewRevealing,
  zoomAt,
} from './tree-layout.ts';

type Member = PackRow | PackSelfRow;

/** How long after a gesture a click is still taken to be its tail, in ms (a touch drag sends none, so the flag must not stay). */
const SWALLOW_MS = 60;
/** On a mouse screen the canvas is as tall as its tree (up to this), so the page's own wheel shows all of it; drag and zoom stay. */
const TALL_MAX = 2_400;
/** Whether the browser shows a focus ring on this element, which is when the focus came from the keyboard. */
const focusVisible = (element: HTMLElement): boolean => {
  try {
    return element.matches(':focus-visible');
  } catch {
    return false;
  }
};

/** What the page needs to draw a card's insides. */
export interface CardInfo {
  /** Everyone under this card at any depth. */
  readonly below: number;
  /** Someone under it, at any depth, needs the reader. */
  readonly needsYou: boolean;
  readonly isOpen: boolean;
  /** A ferret ABOVE "you are here": drawn as a small chip (name, dot, a link), no figures, no fold button. */
  readonly chip: boolean;
  /** This node folds a long row of waiting ferrets into one chip ('+6 waiting'): the whole node is the control; a press calls `onToggle`. */
  readonly more: { readonly count: number; readonly word: string; readonly open: boolean } | undefined;
  /** The card is drawn narrower than 240 px (a child stepped in below level 1): its last line may be the short one. */
  readonly narrow: boolean;
}

/** Whether the reader has opened a branch: the open set always holds the ferrets above and "you are here" too, which are not their doing. */
const readerOpened = (
  open: ReadonlySet<string>,
  root: string | undefined,
  here: string | undefined,
  nodes: ReadonlyMap<string, PackNode>,
): boolean => {
  const path = new Set(pathTo(root, here, nodes));
  for (const id of open) if (!path.has(id)) return true;
  return false;
};

export function TreeCanvas({
  root,
  here = root,
  nodes: given,
  open,
  onToggle,
  renderCard,
  selected,
  onSelect,
  limit,
}: {
  /** Where the drawing starts: the oldest ferret above the asked one, else the asked ferret. */
  readonly root: string | undefined;
  /** The asked ferret, "you are here": the view opens on it. Defaults to `root`. */
  readonly here?: string | undefined;
  readonly nodes: ReadonlyMap<string, PackNode>;
  /** The cards that show the ferrets they started. */
  readonly open: ReadonlySet<string>;
  readonly onToggle: (id: string) => void;
  readonly renderCard: (id: string, info: CardInfo) => ReactNode;
  readonly selected?: string | undefined;
  /** A press on a card (not on a link or button inside it), or Enter on it. */
  readonly onSelect: (id: string) => void;
  readonly limit: number;
}) {
  const [touch, setTouch] = useState(false);
  const phoneRef = useRef(false);
  // The order of the cards stays while a branch or the details are open; "Back to You are here" sorts again.
  const kept = useRef(new Map<string, readonly string[]>());
  const [sorted, setSorted] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `sorted` only asks for a fresh sort
  const nodes = useMemo(
    () => steadyOrder(given, kept.current, readerOpened(open, root, here, given) || selected !== undefined),
    [given, open, selected, sorted, root, here],
  );
  // The canvas's own width decides how many columns of helpers stand under "you are here" (one on a phone).
  const [width, setWidth] = useState(0);
  const layout = useMemo(
    () => layoutTree(root, nodes, open, limit, here, width),
    [root, nodes, open, limit, here, width],
  );
  const counts = useMemo(() => belowOf(nodes), [nodes]);
  const frame = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(420);
  const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
  const viewRef = useRef(view);
  viewRef.current = view;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const size = useCallback((): Size => {
    const box = frame.current?.getBoundingClientRect();
    // The height is the state (what the frame is drawn at next), never the DOM's, which still shows the last drawing's.
    return { width: box?.width ?? 0, height };
  }, [height]);
  // HEIGHT: a wide canvas is the window minus what stands above it (at least 420 px) and no taller than the tree itself; a phone's is at most
  // 60 % of the window, so a strip of page is always left to hold.
  const treeHeight = layout.height + 24;
  useLayoutEffect(() => {
    const measure = (): void => {
      const window_ = window.innerHeight;
      // Any coarse pointer counts: a touch screen the page's own 44 px floor is drawn for, even when the primary pointer is reported as a mouse.
      const touch = window.matchMedia?.('(pointer: coarse), (any-pointer: coarse)').matches === true;
      const phone = window.innerWidth < 600 || touch;
      phoneRef.current = phone;
      const width = frame.current?.getBoundingClientRect().width ?? 0;
      setTouch(touch);
      setWidth(Math.round(width));
      setHeight(Math.round(phone ? Math.min(treeHeight, window_ * 0.6) : Math.min(treeHeight, TALL_MAX)));
    };
    measure();
    window.addEventListener('resize', measure);
    // The canvas's own width changes without the window's: the page's right column takes its part after the first drawing.
    const watcher = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => measure());
    if (frame.current !== null) watcher?.observe(frame.current);
    return () => {
      window.removeEventListener('resize', measure);
      watcher?.disconnect();
    };
  }, [treeHeight]);
  /** Every move goes through here, so none can leave the window without a card. */
  // Once the reader has moved the view (or asked for one), the canvas no longer re-opens it by itself when its own height settles.
  const userMoved = useRef(false);
  const move = useCallback(
    (next: (current: View) => View): void => {
      userMoved.current = true;
      setView(current => keepInView(current, next(current), layoutRef.current, size()));
    },
    [size],
  );
  const opened = useRef(false);
  // Open once when the tree first has a size; later reads keep wherever the reader moved to.
  useEffect(() => {
    // Not for a drawing the measuring has already outdated (across, drawn before the canvas was found to be narrow): the next one is opened.
    if (opened.current || layout.nodes.length === 0 || width === 0) return;
    opened.current = true;
    setView(openView(layout, size(), here));
  }, [layout, size, here, width]);
  // A fresh drawing that leaves no card in the window (a read with fewer ferrets, Fold all after a long drag) opens again.
  useLayoutEffect(() => {
    const box = size();
    if (box.width <= 0 || layout.nodes.length === 0 || !opened.current) return;
    setView(current => (cardInView(layout, current, box) ? current : openView(layout, box, here)));
  }, [layout, size, here]);
  // The height is measured after the first drawing, so the opening view is made again, once it has settled, until the reader moves.
  useEffect(() => {
    if (!opened.current || width === 0 || userMoved.current) return;
    // The new height is the state, not yet the DOM: the view is made for it.
    setView(openView(layoutRef.current, { width, height }, here));
  }, [height, width, here]);
  // The reader has moved the view: a new WIDTH (and only that, not the height every opening changes) places the tree sideways again
  // (in the middle, or against the edge it would be cut at), and keeps what they were looking at vertically.
  useEffect(() => {
    if (!opened.current || width === 0 || !userMoved.current) return;
    const wide = layoutRef.current.width;
    setView(current => {
      const fits = wide * current.scale <= width;
      const x = fits
        ? Math.round((width - wide * current.scale) / 2)
        : Math.max(width - wide * current.scale, Math.min(0, current.x));
      return x === current.x ? current : { ...current, x };
    });
  }, [width]);
  // The buttons stand under a canvas as tall as its tree: the page goes up to the canvas's top when it is above the window.
  const showTop = useCallback((): void => {
    // scrollIntoView finds the scroller by itself (in the app it is the panel, not the window).
    const top = frame.current?.getBoundingClientRect().top ?? 0;
    if (top < 0) frame.current?.scrollIntoView?.({ block: 'start' });
  }, []);
  const back = useCallback(() => {
    userMoved.current = true;
    kept.current.clear();
    setSorted(count => count + 1);
    setView(openView(layoutRef.current, size(), here));
    showTop();
  }, [size, here, showTop]);
  const fit = useCallback(() => {
    userMoved.current = true;
    setView(fitView(layoutRef.current, size()));
    showTop();
  }, [size, showTop]);
  const middle = (): Point => {
    const box = size();
    return { x: box.width / 2, y: box.height / 2 };
  };

  // FOLDING keeps the pressed card where it is on the screen.
  const hold = useRef<{ id: string; x: number; y: number; before?: ReadonlySet<string>; chip?: string } | undefined>(
    undefined,
  );
  const toggle = useCallback(
    (id: string): void => {
      // Unfolding the waiting ones holds the parent they hang from, not the chip that is about to go.
      const holding = nodes.get(id)?.more?.parent ?? id;
      const node = layoutRef.current.nodes.find(candidate => candidate.id === holding);
      // Unfolding the waiting ones reveals (and focuses) the first ferret that was folded in the chip, not the parent's first child.
      const folded = nodes.get(id)?.more;
      const before =
        holding === id || folded?.open === true
          ? undefined
          : new Set(layoutRef.current.nodes.map(candidate => candidate.id));
      userMoved.current = true;
      if (node !== undefined)
        hold.current = {
          id: holding,
          x: node.x,
          y: node.y,
          ...(before === undefined ? {} : { before }),
          // Folding the waiting ones again brings the chip itself into view (and keeps the focus on it).
          ...(folded?.open === true ? { chip: id } : {}),
        };
      onToggle(id);
    },
    [onToggle, nodes],
  );
  useLayoutEffect(() => {
    const held = hold.current;
    if (held === undefined) return;
    hold.current = undefined;
    const node = layout.nodes.find(candidate => candidate.id === held.id);
    if (node === undefined) return;
    const child =
      held.chip ??
      layout.links.find(link => link.from === held.id && (held.before === undefined || !held.before.has(link.to)))?.to;
    // The chip that had the focus is gone: the first ferret it folded in has it now.
    if ((held.before !== undefined || held.chip !== undefined) && child !== undefined)
      frame.current
        ?.querySelector<HTMLElement>(`[data-pack-node="${CSS.escape(child)}"]`)
        ?.focus({ preventScroll: true });
    // On a mouse screen the canvas is as tall as the tree (unless it is higher than the limit), so there is nothing to move: opening and
    // folding leave the view where it is.
    const everythingShows = !phoneRef.current && layout.height + 24 <= TALL_MAX;
    setView(current => {
      const holding = holdCard(current, held, node);
      return child === undefined || everythingShows ? holding : viewRevealing(layout, holding, size(), child, held.id);
    });
  }, [layout, size]);

  // Cards that were not there on the last drawing slide out of the one they hang from. The set is fixed until the layout changes again,
  // so a later render (a new height, a selection) does not take the attribute away and cut the slide short.
  const seen = useRef<ReadonlySet<string>>(new Set());
  const born = useRef(false);
  const fresh = useMemo(
    () =>
      born.current
        ? new Set(layout.nodes.filter(node => !seen.current.has(node.id)).map(node => node.id))
        : new Set<string>(),
    [layout],
  );
  useEffect(() => {
    seen.current = new Set(layout.nodes.map(node => node.id));
    born.current = layout.nodes.length > 0;
  }, [layout]);
  const parentOf = useMemo(() => new Map(layout.links.map(link => [link.to, link.from] as const)), [layout]);

  // Ctrl/⌘ + wheel zooms at the pointer; a wheel with neither is not read at all: the page scrolls. The listener is not
  // passive, because a zoom has to cancel the browser's own page zoom.
  useEffect(() => {
    const element = frame.current;
    if (element === null) return undefined;
    const onWheel = (event: WheelEvent): void => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const box = element.getBoundingClientRect();
      const anchor = { x: event.clientX - box.left, y: event.clientY - box.top };
      move(current => zoomAt(current, anchor, event.deltaY < 0 ? 1.1 : 1 / 1.1));
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [move]);

  // POINTERS. One moves the tree (a drag once it is past the slop), two zoom it; a press that never became a drag is a click.
  const pressView = useRef<View | undefined>(undefined);
  const pointers = useRef(new Map<number, { at: Point; from: Point }>());
  const dragged = useRef(false);
  const pair = (): Pair | undefined => {
    const [first, second] = [...pointers.current.values()];
    return first === undefined || second === undefined || pointers.current.size !== 2
      ? undefined
      : [first.at, second.at];
  };
  const onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    lastInput.current = 'pointer';
    // A finger on the tree is a touch screen whatever the media query said.
    if (event.pointerType === 'touch') setTouch(true);
    if (pointers.current.size === 0) {
      dragged.current = false;
      pressView.current = viewRef.current;
    }
    const at = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, { at, from: at });
  };
  const onPointerMove = (event: PointerEvent): void => {
    const known = pointers.current.get(event.pointerId);
    if (known === undefined) return;
    // A mouse that has been let go somewhere we never heard of (outside the window, before the capture began) is not dragging.
    if (event.pointerType === 'mouse' && event.buttons === 0) {
      pointers.current.delete(event.pointerId);
      return;
    }
    const before = pair();
    const at = { x: event.clientX, y: event.clientY };
    pointers.current.set(event.pointerId, { ...known, at });
    const after = pair();
    if (before !== undefined && after !== undefined) {
      dragged.current = true;
      const box = frame.current?.getBoundingClientRect();
      const step = twoFingerStep(before, after);
      const anchor = { x: step.anchor.x - (box?.left ?? 0), y: step.anchor.y - (box?.top ?? 0) };
      move(current => {
        const panned = { ...current, x: current.x + step.dx, y: current.y + step.dy };
        return zoomAt(panned, anchor, step.factor);
      });
      return;
    }
    if (pointers.current.size !== 1) return;
    if (!dragged.current && !isDrag(known.from, at)) return;
    if (!dragged.current) frame.current?.setPointerCapture?.(event.pointerId);
    dragged.current = true;
    move(current => ({ ...current, x: current.x + at.x - known.at.x, y: current.y + at.y - known.at.y }));
  };
  const onPointerEnd = (event: PointerEvent): void => {
    pointers.current.delete(event.pointerId);
    // A touch drag sends no click after it: the flag that swallows one must not outlive the gesture.
    if (pointers.current.size === 0) setTimeout(() => (dragged.current = false), SWALLOW_MS);
  };
  // A finger that began a page scroll (the browser took the gesture and cancelled it) leaves the tree where the press began.
  const onPointerCancel = (event: PointerEvent): void => {
    const start = pressView.current;
    if (event.pointerType === 'touch' && pointers.current.size === 1 && start !== undefined) setView(start);
    onPointerEnd(event);
  };
  // A drag is never a click, on a card, a link or a button inside it, or on the +N. The card BOX has no press of its own: the page's card
  // carries its own name link and details button; Enter on a focused card is the one select the canvas makes.
  const onClickCapture = (event: React.MouseEvent): void => {
    if (dragged.current) {
      event.stopPropagation();
      event.preventDefault();
      dragged.current = false;
      return;
    }
    // The '+6 waiting' node has no controls inside it: a press anywhere on it unfolds them.
    // The canvas's own node carries both attributes; a page's card may mark its insides too, so ask for the pair.
    const more = (event.target as HTMLElement)
      .closest('[data-pack-more][data-pack-node]')
      ?.getAttribute('data-pack-node');
    if (more !== null && more !== undefined) toggle(more);
  };

  // KEYBOARD. The view follows a focus that came from the keyboard, not one a press gave.
  const lastInput = useRef<'key' | 'pointer'>('key');
  const focusCard = (id: string | undefined): void => {
    if (id === undefined) return;
    frame.current?.querySelector<HTMLElement>(`[data-pack-node="${CSS.escape(id)}"]`)?.focus();
  };
  const onFocus = (event: React.FocusEvent): void => {
    const id = (event.target as HTMLElement).getAttribute('data-pack-node');
    if (id === null || (lastInput.current !== 'key' && !focusVisible(event.target as HTMLElement))) return;
    userMoved.current = true;
    setView(current => viewFollowing(layoutRef.current, current, size(), id));
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    lastInput.current = 'key';
    dragged.current = false;
    const card = (event.target as HTMLElement).closest('[data-pack-node]') as HTMLElement | null;
    const onCard = card !== null && event.target === card;
    const id = card?.getAttribute('data-pack-node') ?? undefined;
    const at = layoutRef.current.nodes.findIndex(node => node.id === id);
    const info = id === undefined ? undefined : counts.get(id);
    const foldable =
      id !== undefined && id !== here && layoutRef.current.nodes.find(node => node.id === id)?.chip !== true;
    if (event.key === '+' || event.key === '=') move(current => zoomAt(current, middle(), 1.2));
    else if (event.key === '-') move(current => zoomAt(current, middle(), 1 / 1.2));
    else if (event.key === '0') fit();
    else if (!onCard || id === undefined) return;
    else if (event.key === 'Enter' || event.key === ' ') {
      if (nodes.get(id)?.more === undefined) onSelect(id);
      else toggle(id);
    } else if (event.key === 'ArrowRight') {
      // A folded card opens first; then the neighbour column (in a grid) or the card into which it opened.
      if (foldable && (info?.below ?? 0) > 0 && !open.has(id)) toggle(id);
      else if (layoutRef.current.columns > 1) focusCard(neighbourColumn(layoutRef.current, id, 1));
      else if ((info?.below ?? 0) > 0) focusCard(layoutRef.current.nodes[at + 1]?.id);
      else return;
    } else if (event.key === 'ArrowLeft') {
      // An open card folds first; then the neighbour column (in a grid) or the parent.
      if (foldable && open.has(id) && (info?.below ?? 0) > 0) toggle(id);
      else if (layoutRef.current.columns > 1) focusCard(neighbourColumn(layoutRef.current, id, -1));
      else focusCard(parentOf.get(id));
    } else if (event.key === 'ArrowDown') focusCard(layoutRef.current.nodes[at + 1]?.id);
    else if (event.key === 'ArrowUp') focusCard(layoutRef.current.nodes[at - 1]?.id);
    else return;
    event.preventDefault();
  };

  const note =
    layout.cut === 0 ? undefined : heldBack(layout.nodes.length, layout.nodes.length + layout.cut, 'ferrets');
  const fits = layout.height * view.scale <= size().height;
  const tipId = useId();
  const arrowId = `fy-pk-arrow-${tipId.replace(/[^a-zA-Z0-9]/gu, '')}`;
  // The cards and the lines are drawn once per layout: a move of the view changes one transform and no card is rendered again.
  const drawn = useMemo(() => {
    const startedBy = (id: string): string | undefined => {
      const parent = (nodes.get(id)?.member as Member | undefined)?.parent;
      return parent === undefined ? undefined : (nodes.get(parent)?.member as Member | undefined)?.name;
    };
    const at = new Map(layout.nodes.map(node => [node.id, node] as const));
    return (
      <>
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
          {layout.rails.map(rail => (
            <path d={rail.d} key={`rail-${rail.from}-${rail.d}`} />
          ))}
          {layout.links.map(link => (
            <path d={link.d} key={`${link.from}-${link.to}`} markerEnd={`url(#${arrowId})`} />
          ))}
        </svg>
        {layout.nodes.map(node => {
          const info = counts.get(node.id) ?? { below: 0, needsYou: false };
          const isOpen = (open.has(node.id) || node.id === here || node.chip) && info.below > 0;
          const more = nodes.get(node.id)?.more;
          const foldable = info.below > 0 && !node.chip && !node.more && node.id !== here;
          const from = at.get(parentOf.get(node.id) ?? '');
          const by = startedBy(node.id);
          const slides = fresh.has(node.id) && from !== undefined;
          return (
            <div
              aria-expanded={info.below > 0 ? isOpen : undefined}
              aria-level={node.depth + 1}
              aria-selected={selected === node.id}
              className="fy-pk-card"
              data-here={node.id === here ? '' : undefined}
              data-pack-more={more === undefined ? undefined : ''}
              data-pack-node={node.id}
              data-selected={selected === node.id ? '' : undefined}
              data-slide={slides ? '' : undefined}
              key={node.id}
              role="treeitem"
              style={
                {
                  left: node.x,
                  top: node.y,
                  width: node.w,
                  height: node.h,
                  '--fy-in-x': `${(from?.x ?? node.x) - node.x}px`,
                  '--fy-in-y': `${(from?.y ?? node.y) - node.y}px`,
                } as React.CSSProperties
              }
              tabIndex={0}
            >
              {renderCard(node.id, {
                below: more === undefined ? info.below : 0,
                needsYou: more === undefined && info.needsYou,
                isOpen: more === undefined && isOpen,
                chip: node.chip,
                narrow: !node.chip && !node.more && node.w < 240,
                more: more === undefined ? undefined : { count: more.count, word: more.word, open: more.open === true },
              })}
              {by === undefined ? null : <span className="fy-pk-sr">started by {by}</span>}
              {!foldable ? null : (
                <button
                  aria-expanded={isOpen}
                  aria-label={`${isOpen ? 'Fold' : 'Open'} the ${info.below} below ${(nodes.get(node.id)?.member as Member | undefined)?.name ?? ''}${info.needsYou ? ', one needs you' : ''}`}
                  className="fy-pk-fold"
                  data-needs={info.needsYou && !isOpen ? '' : undefined}
                  data-pack-fold={node.id}
                  onClick={() => toggle(node.id)}
                  tabIndex={-1}
                  type="button"
                >
                  {isOpen ? '−' : `+${info.below}`}
                </button>
              )}
            </div>
          );
        })}
      </>
    );
  }, [layout, counts, open, here, selected, nodes, fresh, parentOf, toggle, renderCard, arrowId]);
  return (
    <div className="fy-pk-canvas-wrap">
      {/* With 150 cards open Tab would need hundreds of presses: this lands on the first control after the canvas. */}
      <button
        className="fy-pk-skip"
        onClick={() => bar.current?.querySelector<HTMLElement>('button')?.focus()}
        type="button"
      >
        Skip the tree
      </button>
      <div className="fy-pk-canvas" data-pack-canvas="" style={{ height }}>
        <div
          aria-label="Pack tree. Drag to move it, Ctrl or ⌘ and scroll or pinch to zoom, arrow keys to move between ferrets."
          aria-orientation="vertical"
          className="fy-pk-surface"
          data-columns={layout.columns}
          data-scale={view.scale.toFixed(2)}
          data-fits={fits ? '' : undefined}
          onClickCapture={onClickCapture}
          onFocus={onFocus}
          onKeyDown={onKeyDown}
          onDragStart={event => event.preventDefault()}
          onPointerCancel={onPointerCancel}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          ref={frame}
          role="tree"
          style={{ touchAction: fits ? 'pan-y' : 'none' }}
        >
          <div
            className="fy-pk-layer"
            style={{
              width: layout.width,
              height: layout.height,
              transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
            }}
          >
            {drawn}
          </div>
        </div>
      </div>
      <div className="fy-pk-bar" ref={bar}>
        <p className="fy-pk-legend" data-pack-legend="">
          {touch ? 'Drag to move. Pinch to zoom.' : 'Drag to move. Ctrl + scroll or pinch to zoom.'}
        </p>
        {!phoneRef.current && height < treeHeight ? (
          <p className="fy-pk-legend" data-pack-tall="">
            The tree is taller than the canvas: drag to see the rest.
          </p>
        ) : null}
        <div className="fy-pk-controls" data-pack-control="">
          <Button
            aria-label="Zoom out"
            onClick={() => move(current => zoomAt(current, middle(), 1 / 1.2))}
            size="sm"
            variant="quiet"
          >
            −
          </Button>
          <Button
            aria-label="Zoom in"
            onClick={() => move(current => zoomAt(current, middle(), 1.2))}
            size="sm"
            variant="quiet"
          >
            +
          </Button>
          <Button onClick={fit} size="sm" variant="quiet">
            Fit all
          </Button>
          <Button onClick={back} size="sm" variant="quiet">
            Back to You are here
          </Button>
        </div>
      </div>
      {note === undefined ? null : (
        <p className="fy-pk-note" data-pack-held="canvas">
          {note} on the canvas.
        </p>
      )}
    </div>
  );
}
