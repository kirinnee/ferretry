/**
 * THE FLAME CHART: levels one under another, a frame as wide as the time it spent. Our own SVG, no chart library. The look and the
 * behaviour follow Durian's flame part (MIT, https://github.com/kirinnee/durian-markdown, src/parts/flame): tap or Enter zooms, a
 * crumb row goes back, a search lights what matches and says its share, hover and focus say what a frame is, the arrow keys walk
 * the frames, and on a narrow box the time runs down the page with one column per level. What is drawn comes from
 * `flame-model.ts`; this file only lays it out.
 *
 * What is folded or out of the view is not mounted and reads nothing. A frame is never told by colour alone: waiting is striped,
 * a failure has a cross and the word, and the same facts are in the table under the chart.
 */
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { formatDuration, keepTogether } from './format.ts';
import {
  type Axis,
  type BesideBar,
  type Frame,
  type FlameTree,
  cutWords,
  type Crumb,
  stepBack,
  targetOfRect,
  type ZoomTarget,
  foldedReadout,
  groupIsFloor,
  frameReadout,
  layoutFrames,
  makeAxis,
  pathOf,
  percentOf,
  type Rect,
  searchFrames,
  kindTone,
  toneOf,
  topFrames,
  CUT_PX,
} from './flame-model.ts';
import { KIND_TONE, KIND_WORD } from './time-model.ts';
import { useBoxWidth } from './use-box-width.ts';

const GLYPH_PX = 7;
/** What a bar keeps to itself: its 5 px indent, and as much again at the far end. */
const BAR_PAD_PX = 10;
/** The word a kind of work keeps when the full one does not fit its bar. */
const SHORT_WORD: Readonly<Record<string, string>> = {
  build: 'Build',
  ci: 'CI',
  command: 'Cmd',
  ferret: 'Ferret',
  idle: 'Idle',
  model: 'Model',
  none: 'None',
  sleep: 'Sleep',
  you: 'You',
};
/** The thinnest a bar is drawn on its own on a phone: a thumb, so a group of thin ones is a target. */
const PHONE_MIN_PX = 14;
/** On a phone the time runs down the page: each bar of the busiest level gets about this much, and the page scrolls (never squeezed). */
const DOWN_ROW_PX = 16;
const DOWN_MIN_PX = 480;
const DOWN_MAX_PX = 2400;
/** A level of the down layout is at least this wide: a thumb, and room for a label. */
const COLUMN_MIN_PX = 44;
const PHONE_BELOW_PX = 560;

export interface FlameView {
  readonly lo: number;
  readonly hi: number;
}

export interface FlameChartProps {
  readonly tree: FlameTree;
  /** The part of the axis on screen. The caller owns it: a zoom is a request to change it. */
  readonly view: FlameView;
  /** What a tap, a crumb or Escape asks for: a frame (its id) or a group of thin ones (its first and last id); nothing is all of it. */
  readonly onZoom: (target: ZoomTarget | undefined) => void;
  /** The way back from the view, top first: the caller holds it, because a zoom may cut the frames drawn here. */
  readonly crumbs: readonly Crumb[];
  /** The view is a part of the whole: "All" is always there while it is, and Escape always goes a step back (the crumbs may be none). */
  readonly zoomed?: boolean;
  /** What a share is "of": `the whole time`, `this pack`. */
  readonly scope: string;
  readonly title: string;
  /** A place on the axis as words (the time of day, in order; nothing in added up). */
  readonly formatAxis?: ((at: number) => string) | undefined;
  /** What the range line starts with: "All of it", "Read so far", "Zoomed in". */
  readonly range: string;
  /** Commands left running in the background: drawn under the chart, not in the totals. */
  readonly beside?: readonly BesideBar[];
  readonly dimKind: string | null;
  readonly reveal: { readonly key: string; readonly n: number } | undefined;
  /** The jump has lit its bar: say so (its number), so the page keeps the jump from happening again. */
  readonly onRevealed?: (n: number) => void;
  /** A command is ticked off and short or unnamed stretches may still hold some of it: said under the chart, not only in the filter panel. */
  readonly commandNote?: boolean;
  /** The thinnest a zoom reaches, in axis units (1 s in order). */
  readonly minSpan: number;
  /** What the table's time column says; `ms` everywhere here. */
  readonly empty: string;
  /** The page's filter button: it sits in the chart's own row (Filter, the crumbs, Search), so it is drawn here and not above. */
  readonly filters?: ReactNode;
}

/** The frame a jump from Calls or Longest waits means: `m:kind:from-to` (a bar) or `call:offset` (a call). */
export function findRevealed(tree: FlameTree, key: string): Frame | undefined {
  if (key.startsWith('call:')) {
    const offset = Number(key.slice(5));
    return tree.frames.find(frame => frame.offset === offset);
  }
  const match = /^m:([a-z]+):(\d+)-(\d+)$/u.exec(key);
  if (match === null) return undefined;
  const [, kind, from, to] = match;
  const wantFrom = Number(from);
  const wantTo = Number(to);
  const fits = tree.frames.filter(frame => frame.kind === kind && frame.from <= wantFrom && frame.to >= wantTo);
  // the deepest frame that holds it: the call itself when there is one, else the kind of work
  return fits.sort((a, b) => b.depth - a.depth)[0];
}

export const labelFor = (frame: Frame, px: number, failed: boolean): string => {
  const room = Math.floor((px - BAR_PAD_PX) / GLYPH_PX);
  // a turn that is too narrow for its name says only its number ("28", never "Tu…")
  const turn = frame.kind === undefined ? /^Turn (\d+)$/.exec(frame.name) : null;
  if (turn !== null && `${failed ? '✕ ' : ''}${frame.name}`.length > room) {
    const digits = turn[1] as string;
    return digits.length <= Math.floor((px - BAR_PAD_PX) / GLYPH_PX) ? digits : '';
  }
  if (room < 3) return '';
  const full = `${failed ? '✕ ' : ''}${frame.name}`;
  if (full.length <= room) return full;
  // a kind of work that does not fit says its short word ("CI", "Sleep", "You") before it says half of its name
  const short = frame.role === 'kind' && frame.kind !== undefined ? SHORT_WORD[frame.kind] : undefined;
  if (short !== undefined && `${failed ? '✕ ' : ''}${short}`.length <= room) return `${failed ? '✕ ' : ''}${short}`;
  return `${full.slice(0, Math.max(1, room - 1))}…`;
};

export function FlameChart(props: FlameChartProps) {
  const {
    tree,
    view,
    onZoom,
    crumbs,
    zoomed = crumbs.length > 0,
    scope,
    title,
    formatAxis,
    range,
    beside = [],
    dimKind,
    reveal,
    onRevealed,
    commandNote = false,
    minSpan,
    empty,
    filters,
  } = props;
  const host = useRef<HTMLDivElement | null>(null);
  const measured = useBoxWidth(host);
  // before it is measured (and where nothing can be) the chart is drawn at a desktop-ish width: it is made again once the box is known
  const width = measured > 0 ? measured : 640;
  const chartId = useId().replaceAll(':', '');
  const [query, setQuery] = useState('');
  const [active, setActive] = useState<string | undefined>(undefined);
  const [focusId, setFocusId] = useState<string | undefined>(undefined);
  const [revealed, setRevealed] = useState<string | undefined>(undefined);
  const phone = measured > 0 && width < PHONE_BELOW_PX;
  const levels = useMemo(() => tree.frames.reduce((most, frame) => Math.max(most, frame.depth + 1), 0), [tree]);
  const down = phone && levels * COLUMN_MIN_PX <= width;
  const rowH = phone ? 28 : 24;
  const pitch = rowH + 1;
  // the chart is as tall as it takes for the bars of its busiest level to be about a row each, so names fit; the page scrolls
  const downH = useMemo(() => {
    if (!down) return DOWN_MIN_PX;
    const perLevel = new Map<number, number>();
    for (const frame of tree.frames)
      if (frame.to > view.lo && frame.from < view.hi) perLevel.set(frame.depth, (perLevel.get(frame.depth) ?? 0) + 1);
    const most = Math.max(0, ...perLevel.values());
    return Math.min(DOWN_MAX_PX, Math.max(DOWN_MIN_PX, most * DOWN_ROW_PX));
  }, [down, tree, view]);
  const axisPx = down ? downH : Math.max(120, width);
  const axis: Axis = useMemo(() => makeAxis(view.lo, view.hi, tree.cuts, axisPx), [view, tree.cuts, axisPx]);
  const rects = useMemo(
    () => layoutFrames(tree, view, axis, phone ? PHONE_MIN_PX : undefined),
    [tree, view, axis, phone],
  );
  // neighbours of a row differ: the shade alternates by place along each level, not by the order the bars were drawn in
  const shades = useMemo(() => {
    const along = new Map<number, number>();
    const out = new Map<string, number>();
    for (const rect of rects) {
      const place = along.get(rect.depth) ?? 0;
      out.set(rect.id, place % 2);
      along.set(rect.depth, place + 1);
    }
    return out;
  }, [rects]);
  const kinds = useMemo(
    () => [...new Set(tree.frames.flatMap(frame => (frame.kind === undefined ? [] : [frame.kind])))],
    [tree],
  );
  const found = useMemo(() => searchFrames(tree, query), [tree, query]);
  const byId = useMemo(() => new Map(rects.map(rect => [rect.id, rect])), [rects]);
  const shownLevels = useMemo(() => rects.reduce((most, rect) => Math.max(most, rect.depth + 1), 0), [rects]);
  const columnW = down ? width / Math.max(1, shownLevels) : 0;
  const chartH = down ? downH : Math.max(1, shownLevels) * pitch + 2;

  // A zoom made from the chart (a tap, a key, "All", a crumb) may take away the bar that holds the focus: the focus then goes to the bar that
  // holds it now, never to the page body. Only while the focus is still in the chart, so a reader who has moved on to the search keeps it.
  const wantFocus = useRef(false);
  const zoomTo = useCallback(
    (next: ZoomTarget | undefined): void => {
      // only a zoom that really changes the view can take the bar that holds the focus away: no change, no hand-over
      const changes =
        next === undefined ? zoomed : Math.abs(next.view.lo - view.lo) > 1 || Math.abs(next.view.hi - view.hi) > 1;
      wantFocus.current = changes;
      if (next === undefined) {
        onZoom(undefined);
        return;
      }
      // never thinner than the finest view a read can answer
      const span = next.view.hi - next.view.lo;
      if (span >= minSpan) {
        onZoom(next);
        return;
      }
      const middle = (next.view.lo + next.view.hi) / 2;
      onZoom({ ...next, view: { lo: middle - minSpan / 2, hi: middle + minSpan / 2 } });
    },
    [onZoom, minSpan, zoomed, view],
  );
  const zoomFrame = (rect: Rect): void => {
    const target = targetOfRect(tree, rect);
    if (target !== undefined) zoomTo(target);
  };

  // A jump from Calls or Longest waits: the panel has zoomed to the bar; its frame is lit and holds the focus. ONCE per jump: a live
  // read draws the tree again, and that must not pull the focus out of the search box (or scroll) every few seconds.
  const jumped = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (reveal === undefined || jumped.current === reveal.n) return;
    const frame = findRevealed(tree, reveal.key);
    if (frame === undefined) return;
    jumped.current = reveal.n;
    onRevealed?.(reveal.n);
    setRevealed(frame.id);
    setFocusId(frame.id);
    setActive(frame.id);
    requestAnimationFrame(() =>
      host.current
        ?.querySelector<SVGElement>(`[data-frame="${CSS.escape(frame.id)}"]`)
        ?.focus?.({ preventScroll: false }),
    );
  }, [reveal, tree, onRevealed]);

  // A drawn bar holds a match when it, a member of it (a group of thin bars), or anything under it that is not drawn on its own matches.
  const drawn = useMemo(() => {
    const ids = new Set<string>();
    for (const rect of rects) {
      if (rect.folded === undefined) ids.add(rect.id);
      else for (const each of rect.folded.ids) ids.add(each);
    }
    return ids;
  }, [rects]);
  const deepHas = (id: string): boolean =>
    found.ids.has(id) || (tree.byId.get(id)?.children.some(child => deepHas(child)) ?? false);
  const holds = (rect: Rect): boolean => {
    if (found.ids.size === 0) return false;
    if (rect.folded !== undefined) return rect.folded.ids.some(each => deepHas(each));
    return (
      found.ids.has(rect.id) ||
      (tree.byId.get(rect.id)?.children.some(child => !drawn.has(child) && deepHas(child)) ?? false)
    );
  };

  useEffect(() => {
    if (!wantFocus.current) return;
    const root = host.current;
    if (root === null) return;
    const at = document.activeElement;
    const inChart = at !== null && root.contains(at);
    const onBar = inChart && at.closest('[data-frame]') !== null;
    const stray = at === null || at === document.body || (inChart && !onBar);
    if (onBar || !stray) {
      wantFocus.current = false;
      return;
    }
    // the bar that holds what had the focus: itself, its group, or the nearest bar above it
    let holder: string | undefined;
    for (let id = focusId; id !== undefined && holder === undefined; id = tree.byId.get(id)?.parent) {
      holder = rects.find(rect => rect.id === id || rect.folded?.ids.includes(id))?.id;
    }
    holder ??= rects[0]?.id;
    if (holder === undefined) return;
    wantFocus.current = false;
    setFocusId(holder);
    setActive(holder);
    root.querySelector<SVGElement>(`[data-frame="${CSS.escape(holder)}"]`)?.focus({ preventScroll: true });
  }, [rects, focusId, tree]);

  const moveFocus = (to: string | undefined): void => {
    if (to === undefined) return;
    setFocusId(to);
    setActive(to);
    requestAnimationFrame(() => host.current?.querySelector<SVGElement>(`[data-frame="${CSS.escape(to)}"]`)?.focus());
  };
  const onKey = (event: KeyboardEvent<SVGSVGElement>): void => {
    const id = (event.target as Element).closest('[data-frame]')?.getAttribute('data-frame');
    if (id === null || id === undefined) return;
    const rect = byId.get(id);
    if (rect === undefined) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      zoomFrame(rect);
      return;
    }
    if (event.key === 'Escape' || event.key === 'Backspace') {
      if (zoomed) {
        event.preventDefault();
        zoomTo(stepBack(crumbs, view));
      }
      return;
    }
    // The arrows walk what is DRAWN: a group of thin bars is one stop, and the next stop is the next bar after it, never one of its own.
    const parentOf = (rect_: Rect): string | undefined => tree.byId.get(rect_.id)?.parent;
    const siblings = rects.filter(other => parentOf(other) === parentOf(rect)).map(other => other.id);
    const at = siblings.indexOf(id);
    // the arrows follow what is on screen: along the axis to the next frame, across it to the parent or the first child
    const [back, forward, parentKey, childKey] = down
      ? ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']
      : ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'];
    let to: string | undefined;
    if (event.key === forward) to = siblings[Math.min(siblings.length - 1, at + 1)];
    else if (event.key === back) to = siblings[Math.max(0, at - 1)];
    else if (event.key === parentKey) to = parentOf(rect) ?? id;
    else if (event.key === childKey) to = rects.find(other => parentOf(other) === rect.id)?.id ?? id;
    else return;
    event.preventDefault();
    moveFocus(to);
  };

  const shown = active === undefined ? undefined : byId.get(active);
  const readout =
    shown === undefined
      ? undefined
      : shown.folded !== undefined
        ? foldedReadout(tree, shown.folded.ms, shown.folded.ids.length, scope, groupIsFloor(tree, shown.folded.ids))
        : (() => {
            const frame = tree.byId.get(shown.id);
            return frame === undefined ? undefined : frameReadout(tree, frame, scope);
          })();
  const top = useMemo(() => topFrames(tree, 40), [tree]);
  const [tableOpen, setTableOpen] = useState(false);
  const first = rects[0]?.id;
  const tabbable = focusId !== undefined && byId.has(focusId) ? focusId : first;
  const stripe = `fl-stripe-${chartId}`;

  // Nothing to draw: the box stays (it is measured once, and a chart drawn later must find its width), and so does the bar, or the filter panel
  // would close under the hand that is ticking a kind back.
  // The way back: "All" is always there while the view is a part of the whole (also on an empty chart), then the steps that are known.
  const nav = !zoomed ? null : (
    <nav aria-label="Zoomed to" className="fy-fl-crumbs" data-flame-crumbs="">
      <button onClick={() => zoomTo(undefined)} type="button">
        All
      </button>
      {crumbs.map((crumb, index) => (
        <span className="fy-fl-crumb" key={crumb.id}>
          <span aria-hidden="true">›</span>
          <button
            aria-current={index === crumbs.length - 1 ? 'true' : undefined}
            onClick={() => zoomTo(crumb.target)}
            type="button"
          >
            {crumb.name}
          </button>
        </span>
      ))}
    </nav>
  );
  if (tree.frames.length === 0)
    return (
      <div className="fy-fl" data-flame="" ref={host}>
        <div className="fy-fl-bar">
          {filters}
          {nav}
        </div>
        <p className="tm-cap" data-flame-empty="">
          {zoomed ? 'Everything in this part is left out.' : empty}
        </p>
      </div>
    );

  // A label a cut mark passes through sits on a plate in its bar's colour, drawn above the marks, so no line strikes the words.
  const crossedBy = (place: { x: number; y: number }, y: number, wide: number): boolean =>
    axis.marks.some(mark =>
      down
        ? mark.at < y + 7 && mark.at + CUT_PX > y - 7
        : mark.at < place.x + 2 + wide && mark.at + CUT_PX > place.x + 2,
    );
  const coordinates = (rect: Rect): { x: number; y: number; w: number; h: number } =>
    down
      ? { x: rect.depth * columnW, y: rect.a0, w: Math.max(1, columnW - 1), h: Math.max(1, rect.a1 - rect.a0) }
      : { x: rect.a0, y: rect.depth * pitch + 1, w: Math.max(1, rect.a1 - rect.a0), h: rowH };

  return (
    <div className="fy-fl" data-down={down ? '' : undefined} data-flame="" ref={host}>
      <div className="fy-fl-bar">
        {filters}
        {nav}
        <label className="fy-fl-search">
          <span className="fy-fl-sr">Search</span>
          <input
            onChange={event => setQuery(event.currentTarget.value)}
            placeholder="Search"
            type="search"
            value={query}
          />
        </label>
      </div>
      {query.trim() === '' ? null : (
        <p className="tm-cap" data-flame-found="">
          {found.ids.size === 0
            ? 'Nothing matches.'
            : `${String(found.ids.size)} ${found.ids.size === 1 ? 'bar matches' : 'bars match'} · ${String(percentOf(found.ms, tree.total))}% of ${scope}`}
        </p>
      )}
      <p className="fy-fl-axis" data-flame-axis="">
        <span>
          {range}
          {formatAxis === undefined ? '' : `: ${formatAxis(view.lo)}`}
        </span>
        {formatAxis === undefined ? null : <span>{formatAxis(view.hi)}</span>}
      </p>
      <p className="tm-mut" data-flame-levels="">
        {down ? 'Left to right' : 'Top to bottom'}: {tree.levels.join(', ')}.
      </p>
      <div className="fy-fl-box">
        {/* biome-ignore lint/a11y/useSemanticElements: the chart is an <svg>; a fieldset cannot hold one's bars, so the group role names it */}
        <svg
          aria-label={title}
          height={chartH}
          onKeyDown={onKey}
          role="group"
          viewBox={`0 0 ${String(width)} ${String(chartH)}`}
          width={width}
        >
          <defs>
            <pattern height="6" id={stripe} patternTransform="rotate(45)" patternUnits="userSpaceOnUse" width="6">
              <rect fill="var(--bg)" fillOpacity="0.55" height="3" width="6" />
            </pattern>
          </defs>
          {rects.map(rect => {
            const frame = tree.byId.get(rect.id);
            if (frame === undefined) return null;
            const place = coordinates(rect);
            const folded = rect.folded !== undefined;
            const failed = !folded && frame.failed > 0;
            const along = down ? place.h : place.w;
            // a match inside a group of thin bars lights the group: the bar that holds it is the one drawn
            const holdsMatch = holds(rect);
            const dim =
              (dimKind !== null && frame.kind !== undefined && frame.kind !== dimKind) ||
              (found.ids.size > 0 && !holdsMatch);
            const lit = holdsMatch;
            const tone = folded ? kindTone(rect.folded?.kind) : toneOf(frame);
            const turn = !folded && frame.kind === undefined;
            const label = folded
              ? along >= 24
                ? `+${String(rect.folded?.ids.length ?? 0)}`
                : ''
              : labelFor(frame, down ? columnW : place.w, failed);
            const room = place.h >= 14;
            const crossed =
              !folded &&
              label !== '' &&
              room &&
              crossedBy(place, place.y + Math.min(place.h / 2, 13), label.length * GLYPH_PX + 6);
            return (
              // biome-ignore lint/a11y/useSemanticElements: a bar is a <g> inside the chart's <svg>; SVG has no <button>, so it takes the role, a tab stop, and Enter and Space (onKeyDown)
              <g
                aria-label={
                  folded
                    ? foldedReadout(
                        tree,
                        rect.folded?.ms ?? 0,
                        rect.folded?.ids.length ?? 0,
                        scope,
                        groupIsFloor(tree, rect.folded?.ids ?? []),
                      )
                    : frameReadout(tree, frame, scope)
                }
                className="fy-fl-frame"
                data-dim={dim ? '' : undefined}
                data-failed={failed ? '' : undefined}
                data-folded={folded ? '' : undefined}
                data-frame={rect.id}
                data-turn={turn ? '' : undefined}
                data-lit={lit ? '' : undefined}
                data-revealed={revealed === frame.id ? '' : undefined}
                key={rect.id}
                onClick={() => {
                  setFocusId(rect.id);
                  setActive(rect.id);
                  zoomFrame(rect);
                }}
                onFocus={() => setActive(rect.id)}
                onPointerEnter={() => setActive(rect.id)}
                role="button"
                tabIndex={rect.id === tabbable ? 0 : -1}
                transform={`translate(${String(place.x)} ${String(place.y)})`}
              >
                <rect
                  className="fy-fl-rect"
                  height={place.h}
                  rx={3}
                  style={
                    turn
                      ? undefined
                      : { fill: `color-mix(in srgb, ${tone} ${shades.get(rect.id) === 0 ? 55 : 42}%, var(--bg))` }
                  }
                  width={place.w}
                />
                {frame.waiting && !folded ? (
                  <rect fill={`url(#${stripe})`} height={place.h} pointerEvents="none" rx={3} width={place.w} />
                ) : null}
                {label !== '' && room && !folded && !crossed ? (
                  <text className="fy-fl-label" dominantBaseline="central" x={5} y={Math.min(place.h / 2, 13)}>
                    {label}
                  </text>
                ) : null}
              </g>
            );
          })}
          {axis.marks.map(mark => (
            <g className="fy-fl-cut" key={`${String(mark.cut.from)}-${String(mark.cut.to)}`}>
              <title>{cutWords(mark.cut)}</title>
              <rect
                height={down ? CUT_PX : chartH}
                width={down ? width : CUT_PX}
                x={down ? 0 : mark.at}
                y={down ? mark.at : 0}
              />
            </g>
          ))}
          {rects.map(rect => {
            const frame = tree.byId.get(rect.id);
            if (frame === undefined) return null;
            const place = coordinates(rect);
            const folded = rect.folded !== undefined;
            const along = down ? place.h : place.w;
            const word = folded
              ? along >= 14
                ? `+${String(rect.folded?.ids.length ?? 0)}`
                : ''
              : labelFor(frame, down ? columnW : place.w, frame.failed > 0);
            if (word === '' || place.h < 14) return null;
            const y = place.y + Math.min(place.h / 2, 13);
            const wide = word.length * GLYPH_PX + 6;
            if (!folded && !crossedBy(place, y, wide)) return null;
            const turn = !folded && frame.kind === undefined;
            const fill = turn
              ? 'var(--bg)'
              : `color-mix(in srgb, ${folded ? kindTone(rect.folded?.kind) : toneOf(frame)} ${shades.get(rect.id) === 0 ? 55 : 42}%, var(--bg))`;
            return (
              <g key={`n-${rect.id}`} pointerEvents="none">
                {/* a plate in the bar's own colour: a cut mark may run behind the bar, but never through its words */}
                <rect data-flame-label-plate="" fill={fill} height={14} rx={2} width={wide} x={place.x + 2} y={y - 7} />
                <text
                  aria-hidden="true"
                  className="fy-fl-label"
                  dominantBaseline="central"
                  tabIndex={-1}
                  x={place.x + 5}
                  y={y}
                >
                  {word}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      {kinds.length === 0 ? null : (
        <ul aria-label="Colours" className="fy-fl-key" data-flame-key="">
          {kinds.map(kind => (
            <li key={kind}>
              <span aria-hidden="true" className="fy-fl-sw" style={{ ['--c' as string]: KIND_TONE[kind] }} />
              <span>{KIND_WORD[kind]}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="fy-fl-readout" data-flame-readout="">
        {readout ?? 'Tap a bar to zoom in. Search, or use the arrow keys to walk the bars.'}
      </p>
      {tree.leftOutMs > 0 ? (
        <p className="tm-cap" data-flame-left-out="">
          {leftOutSentence(tree.leftOutMs, axis.marks.length, axis.unmarked.count)}
        </p>
      ) : null}
      {commandNote ? (
        <p className="tm-cap" data-flame-chart-note="">
          Short or unnamed stretches may still hold some of a command that is left out.
        </p>
      ) : null}
      {axis.marks.length === 0 ? null : (
        <details className="fy-fl-marks tm-cap" data-flame-marks="">
          <summary>{String(axis.marks.length)} marked on the chart: where, and how long</summary>
          <ul>
            {axis.marks.map(mark => (
              <li key={`${String(mark.cut.from)}-${String(mark.cut.to)}`}>
                {formatAxis === undefined ? '' : `${formatAxis(mark.cut.from)}, `}
                {keepTogether(cutWords(mark.cut))}
              </li>
            ))}
          </ul>
        </details>
      )}
      {beside.length === 0 ? null : <Background bars={beside} scope={scope} />}
      <details
        className="fy-fl-table"
        onToggle={event => setTableOpen((event.currentTarget as HTMLDetailsElement).open)}
        open={tableOpen}
      >
        <summary>Table</summary>
        {tableOpen ? (
          <table data-flame-table="">
            <thead>
              <tr>
                <th scope="col">Frame</th>
                <th scope="col">Own</th>
                <th scope="col">Total</th>
                <th scope="col">Share</th>
              </tr>
            </thead>
            <tbody>
              {top.map(frame => (
                <tr key={frame.id}>
                  <th scope="row">{pathOf(tree, frame)}</th>
                  <td>
                    {frame.atLeast === true ? 'at least ' : ''}
                    {formatDuration(frame.self)}
                  </td>
                  <td>
                    {frame.atLeast === true ? 'at least ' : ''}
                    {formatDuration(frame.ms)}
                  </td>
                  <td>{String(percentOf(frame.ms, tree.total))}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </details>
    </div>
  );
}

/** Commands left running in the background: listed, with their kind and length, and said not to be in the totals. */
function Background({ bars, scope }: { readonly bars: readonly BesideBar[]; readonly scope: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? bars : bars.slice(0, 8);
  return (
    <div className="fy-fl-bg" data-flame-background="">
      <p className="tm-cap">In the background, not in the totals ({String(bars.length)}):</p>
      <ul>
        {shown.map(bar => (
          <li data-failed={bar.failed ? '' : undefined} key={bar.id}>
            <span aria-hidden="true" className="fy-fl-sw" style={{ ['--c' as string]: KIND_TONE[bar.kind] }} />
            {bar.failed ? '✕ ' : ''}
            {bar.name} · {KIND_WORD[bar.kind]} · {bar.endKnown ? '' : 'at least '}
            {keepTogether(formatDuration(bar.to - bar.from))}
            {bar.endKnown ? '' : ' · end not recorded'}
          </li>
        ))}
      </ul>
      {bars.length > 8 ? (
        <button className="tm-link" onClick={() => setAll(previous => !previous)} type="button">
          {all ? 'Show fewer' : `Show all ${String(bars.length)}`}
        </button>
      ) : null}
      <span className="fy-fl-sr">Not part of {scope}.</span>
    </div>
  );
}

/** What was cut out, in one line: all of it, how many stretches, and how many of those are marked on the chart. Nothing is lost silently. */
export function leftOutSentence(ms: number, marked: number, unmarked: number): string {
  const stretches = marked + unmarked;
  const count = stretches === 0 ? '' : ` in ${String(stretches)} ${stretches === 1 ? 'stretch' : 'stretches'}`;
  const how =
    stretches === 0
      ? ''
      : unmarked === 0
        ? ` (all marked on the chart)`
        : marked === 0
          ? ` (too short to mark)`
          : ` (${String(marked)} marked on the chart, the other ${String(unmarked)} too short to mark)`;
  return `Left out: ${formatDuration(ms)}${count}${how}.`;
}
