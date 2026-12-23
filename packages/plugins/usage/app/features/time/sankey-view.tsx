/**
 * THE SANKEY OF TIME: [ferrets >] kind of work > command word > program, a flow as thick as the time it took. Our own SVG; the layout
 * is `sankey-model.ts`. A node says its name and, under it, its time and share, when there is room: room for one line only, the
 * name; no room, no label (the list and the readout have every figure). Tap or focus a node or a flow and its whole path stays while
 * the rest fades; one line under the picture says it in words. A column with more nodes than fit shows the largest and one "N more"
 * node that opens, and can be closed again. On a phone it is a folded list first, and the diagram (top to bottom) one tap away.
 *
 * It covers the whole time, not the part zoomed to, and says so; over a pack the time of ferrets side by side adds up to more
 * than the clock, and says that too.
 */
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { SegmentedChoice } from '@ferretry/app/ui';
import { useBoxWidth } from './use-box-width.ts';
import { percentOf } from './flame-model.ts';
import {
  fitLabel,
  GLYPH_PX,
  levelsLine,
  shortKindWord,
  spreadLabels,
  wantedAcross,
  duration,
  atLeast,
  figuresOf,
  type Label,
  layoutSankey,
  introLine,
  linkKey,
  LINE_PX,
  NODE_BAR_PX,
  nodeSentence,
  nodeTone,
  type Picked,
  pickSentence,
  type PlacedNode,
  ribbonPath,
  type SankeyGraph,
  type SankeyNode,
  type SankeyRow,
  shadeOf,
  traceOf,
} from './sankey-model.ts';
import { KIND_TONE } from './time-model.ts';

const PHONE_BELOW_PX = 560;
/** How tall the nodes' area is across the columns on a desktop: it follows the most crowded column, so few nodes make a short picture. */
const ACROSS_MIN = 320;
const ACROSS_MAX = 640;
/** The biggest band is at least this thick on a desktop when the picture may grow to ACROSS_MAX: the width of a band is the message. */
const BIGGEST_PX = 150;
/** The gap between two bars of a desktop column: labels move apart, not nodes. */
const DESKTOP_GAP_PX = 8;
/** What a label of two lines takes, and the least between two. */
const LABEL_BLOCK_PX = 2 * LINE_PX;
/** The room for the column headings over the picture (on a phone, over each level). */
const HEAD_PX = 22;
/** On a phone, the room over the first level when it is the kinds: their short words hang over their bars. */
const ABOVE_PX = 18;
/** How long the picture is along the flow on a phone, and the band kept under its last column for that column's labels. */
const FLOW_PHONE = 600;
const PHONE_TAIL = 36;

export type SankeyLook = 'diagram' | 'list';

const LOOKS = [
  { value: 'list', label: 'List' },
  { value: 'diagram', label: 'Diagram' },
] as const;

const samePick = (a: Picked | undefined, b: Picked): boolean =>
  a !== undefined && ('node' in a ? 'node' in b && a.node === b.node : 'link' in b && a.link === b.link);

export function SankeyView({
  graph,
  rows,
  onToggleParent,
  onToggleRow,
  onShowInList,
  listShown,
  onListShown,
  look,
  onLook,
  scope,
  filters,
}: {
  readonly graph: SankeyGraph;
  /** The same sum as a tree, for the list. */
  readonly rows: readonly SankeyRow[];
  /** Opens a parent's "N more" in the list, or closes it again. */
  readonly onToggleParent: (parent: string) => void;
  /** Opens or closes one row of the list. */
  readonly onToggleRow: (id: string) => void;
  /** "Show them in the list": opens the list with the nodes a "N more" node folds visible. */
  readonly onShowInList: (node: SankeyNode) => void;
  /** Whether the list under the diagram is open (a desktop), and its switch. */
  readonly listShown: boolean;
  readonly onListShown: (shown: boolean) => void;
  /** `undefined` chooses by width: the list on a phone (the diagram is one tap away), the diagram with the list under it elsewhere. */
  readonly look: SankeyLook | undefined;
  readonly onLook: (look: SankeyLook) => void;
  /** The one line that says what it covers. */
  readonly scope?: string | undefined;
  /** The Filter button, on the line of the words over the picture; it stays there when there is nothing to draw. */
  readonly filters: ReactNode;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const width = useBoxWidth(host);
  const id = useId().replaceAll(':', '');
  const measured = width > 0 ? width : 640;
  const phone = measured < PHONE_BELOW_PX;
  const [picked, setPicked] = useState<Picked | undefined>(undefined);
  const [point, setPoint] = useState<Picked | undefined>(undefined);
  // "Show them in the list" opens the list; the focus goes to the first of those rows once they are there
  const [focusRows, setFocusRows] = useState<ReadonlySet<string> | undefined>(undefined);
  useEffect(() => {
    if (focusRows === undefined) return;
    const rows = [...(host.current?.querySelectorAll('[data-sankey-list] li') ?? [])];
    const first = rows.find(row => focusRows.has(row.getAttribute('data-step') ?? ''));
    (first?.querySelector('.fy-sk-row') as HTMLElement | null)?.focus();
    setFocusRows(undefined);
  }, [focusRows]);
  const down = phone;
  const flow = down ? FLOW_PHONE : measured;
  const crowded = Math.max(0, ...graph.columns.map(column => column.length));
  const tail = down ? PHONE_TAIL : Math.min(150, Math.round(measured * 0.2));
  const across = down
    ? Math.max(120, measured)
    : wantedAcross(graph, { lo: ACROSS_MIN, hi: ACROSS_MAX, biggest: BIGGEST_PX, gap: DESKTOP_GAP_PX });
  const layout = useMemo(
    () => layoutSankey(graph, flow, across, tail, down ? (crowded > 6 ? 10 : undefined) : DESKTOP_GAP_PX),
    [graph, flow, across, tail, down, crowded],
  );
  const kindsFirst = down && (graph.columns[0] ?? []).some(node => shortKindWord(node) !== undefined);
  const head = down ? (kindsFirst ? ABOVE_PX : 0) : HEAD_PX;
  // desktop: each label wants its node's middle and gives way to its neighbours, so a thin node may have a label a little lower
  const tops = useMemo(() => {
    const out = new Map<string, { top: number; label: Label | undefined }>();
    if (down) return out;
    graph.columns.forEach((column, index) => {
      const last = index === graph.columns.length - 1;
      const placed = column
        .filter(node => node.through !== true)
        .map(node => layout.byId.get(node.id))
        .filter((each): each is PlacedNode => each !== undefined)
        .sort((a, b) => a.b - b.b);
      const labels = placed.map(each =>
        fitLabel(
          each.node.name,
          figuresOf(graph, each.node),
          last ? Math.max(0, flow - each.a - NODE_BAR_PX - 10) : layout.step - NODE_BAR_PX - 14,
          LABEL_BLOCK_PX,
        ),
      );
      const heights = labels.map(label =>
        label === undefined ? 0 : label.figures === undefined ? LINE_PX : LABEL_BLOCK_PX,
      );
      const spread = spreadLabels(
        placed.map(each => each.b + each.thickness / 2),
        heights,
        across,
      );
      for (const [at, each] of placed.entries())
        out.set(each.node.id, { top: spread[at] as number, label: labels[at] });
    });
    return out;
  }, [graph, layout, down, flow, across]);
  // phone: a kind's short word hangs over its bar where the flows leave room; the three biggest always have theirs
  const above = useMemo(() => {
    const out = new Map<string, { x: number; y: number; word: string }>();
    if (!down) return out;
    const taken: { from: number; to: number }[] = [];
    const kinds = layout.nodes
      .filter(each => shortKindWord(each.node) !== undefined)
      .sort((a, b) => b.node.ms - a.node.ms);
    kinds.forEach((each, rank) => {
      const word = shortKindWord(each.node) as string;
      const wide = word.length * GLYPH_PX;
      const x = Math.max(0, Math.min(each.b, across - wide));
      if (rank >= 3 && taken.some(other => x < other.to + 4 && x + wide > other.from - 4)) return;
      taken.push({ from: x, to: x + wide });
      out.set(each.node.id, { x, y: each.a - 7, word });
    });
    return out;
  }, [down, layout, across]);
  const shades = useMemo(() => {
    const out = new Map<string, number>();
    for (const column of graph.columns)
      for (const [index, node] of column.filter(each => each.through !== true).entries())
        out.set(node.id, shadeOf(index));
    return out;
  }, [graph]);
  // what is followed: a pointer or focus on it for a moment, or a tap that holds it
  // only what is still in the picture is followed: after a filter, a refresh or a fold a gone pick lights nothing and fades nothing
  const exists = (pick: Picked | undefined): Picked | undefined => {
    if (pick === undefined) return undefined;
    if ('node' in pick) {
      const placed = layout.byId.get(pick.node);
      return placed !== undefined && placed.node.through !== true ? pick : undefined;
    }
    return graph.links.some(each => linkKey(each) === pick.link) ? pick : undefined;
  };
  const livePicked = exists(picked);
  const livePoint = exists(point);
  const on = livePoint ?? livePicked;
  // a pick that is gone lights nothing and moves nothing: it is only forgotten
  useEffect(() => {
    if (picked !== undefined && livePicked === undefined) setPicked(undefined);
    if (point !== undefined && livePoint === undefined) setPoint(undefined);
  }, [picked, point, livePicked, livePoint]);
  const trace = useMemo(() => (on === undefined ? undefined : traceOf(graph, on)), [graph, on]);
  const sentence = on === undefined ? undefined : pickSentence(graph, on);
  const chosen: SankeyLook = look ?? (phone ? 'list' : 'diagram');
  // one host box in every state, so its width is measured once and stays right when a kind is brought back
  const empty = graph.total <= 0;
  const labelOf = (placed: PlacedNode): Label | undefined => {
    if (!down) return tops.get(placed.node.id)?.label;
    // a kind says its short word over its bar; the others say their name only where it fits, and are otherwise not drawn (a tap says it)
    if (above.has(placed.node.id) || shortKindWord(placed.node) !== undefined) return undefined;
    const peers = layout.nodes
      .filter(each => each.node.column === placed.node.column && each.node.through !== true)
      .sort((a, b) => a.b - b.b);
    const next = peers[peers.indexOf(placed) + 1];
    const room = Math.max(0, (next === undefined ? across : next.b) - placed.b);
    const lastColumn = graph.columns.findIndex(column => column.includes(placed.node)) === graph.columns.length - 1;
    return fitLabel(
      placed.node.name,
      figuresOf(graph, placed.node),
      Math.min(room, across - placed.b - 2),
      lastColumn ? tail - 4 : layout.step - NODE_BAR_PX - 6,
      false,
    );
  };
  // a flow into an invisible place is the flow it goes on as: the same colour, the same stripes, one band
  const meant = (id: string | undefined) => {
    let node = id === undefined ? undefined : layout.byId.get(id)?.node;
    while (node?.through === true) {
      const onward = graph.links.find(link => link.from === (node as { id: string }).id);
      node = onward === undefined ? undefined : layout.byId.get(onward.to)?.node;
    }
    return node;
  };
  const flowKey = (link: { from: string; to: string }): string => linkKey(link);
  const pickedMore =
    livePicked !== undefined && 'node' in livePicked
      ? layout.byId.get(livePicked.node)?.node.more === undefined
        ? undefined
        : layout.byId.get(livePicked.node)?.node
      : undefined;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the handler only hears Escape bubbling up from the nodes (real focusable buttons) inside; the box itself takes no focus and no tap.
    <div
      className="fy-sk"
      data-sankey=""
      onKeyDown={event => {
        if (event.key === 'Escape') {
          setPicked(undefined);
          setPoint(undefined);
        }
      }}
      ref={host}
    >
      <div className="fy-sk-intro">
        <p className="tm-mut" data-sankey-scope="">
          {introLine(graph)}
          {scope === undefined ? '' : ` ${scope}`}
        </p>
        {filters}
      </div>
      {empty ? (
        <p className="tm-cap" data-sankey-empty="">
          {graph.leftOut.length === 0
            ? 'Nothing recorded yet.'
            : 'Nothing to draw: everything is left out. Use Filter to bring a kind back.'}
        </p>
      ) : (
        <>
          {phone ? (
            <div className="fy-fl-modes">
              <SegmentedChoice
                label="How to show the flows"
                layout="fit"
                onChange={onLook}
                options={LOOKS}
                size="sm"
                value={chosen}
              />
            </div>
          ) : null}
          {phone && chosen === 'diagram' ? (
            <p className="tm-cap" data-sankey-levels="">
              {levelsLine(graph)}
            </p>
          ) : null}
          {phone && chosen === 'list' ? (
            <SankeyTree graph={graph} onToggleParent={onToggleParent} onToggleRow={onToggleRow} rows={rows} />
          ) : (
            <>
              {/* biome-ignore lint/a11y/useSemanticElements: an SVG cannot be a <fieldset>; the group names the picture whose nodes are the focusable buttons. */}
              <svg
                aria-label="Where the time went, as flows"
                data-following={trace === undefined ? undefined : ''}
                height={(down ? flow : across) + head}
                role="group"
                viewBox={`0 0 ${String(down ? across : flow)} ${String((down ? flow : across) + head)}`}
                width={down ? across : flow}
              >
                <g transform={`translate(0 ${String(head)})`}>
                  <g className="fy-sk-links">
                    {layout.links.map(link => {
                      const from = layout.byId.get(link.link.from)?.node;
                      const to = meant(link.link.to);
                      const key = flowKey(link.link);
                      const shade = shades.get(to?.id ?? link.link.to) ?? 72;
                      const d = ribbonPath(layout, link, down, { flow, across });
                      // only the picked share of a flow is lit: the rest of its band stays soft
                      const lit = trace?.links.get(key);
                      const part = lit !== undefined && lit < link.link.ms;
                      const tone = from === undefined || to === undefined ? 'var(--fg-soft)' : nodeTone(to);
                      return (
                        <g data-faded={trace !== undefined && lit === undefined ? '' : undefined} key={key}>
                          {/* biome-ignore lint/a11y/noStaticElementInteractions: a flow is a pointer shortcut; the same facts are on the focusable nodes and in the list (a screen reader and the keys never need the flow). */}
                          <path
                            className="fy-sk-link"
                            d={d}
                            data-flow={key}
                            data-on={lit !== undefined ? '' : undefined}
                            data-part={part ? '' : undefined}
                            onClick={() =>
                              setPicked(previous => (samePick(previous, { link: key }) ? undefined : { link: key }))
                            }
                            onPointerEnter={() => setPoint({ link: key })}
                            onPointerLeave={() => setPoint(undefined)}
                            style={{
                              ['--c' as string]: tone,
                              ['--soft' as string]: `${String(Math.round(shade / 2))}%`,
                            }}
                          />
                          {part ? (
                            <path
                              className="fy-sk-lit"
                              d={ribbonPath(layout, { ...link, thickness: Math.max(1, lit * layout.scale) }, down, {
                                flow,
                                across,
                              })}
                              style={{ ['--c' as string]: tone }}
                            />
                          ) : null}
                          {to?.waiting === true ? (
                            <path d={d} fill={`url(#fy-sk-stripe-${id})`} pointerEvents="none" />
                          ) : null}
                        </g>
                      );
                    })}
                  </g>
                  <g className="fy-sk-nodes">
                    {layout.nodes
                      .filter(placed => placed.node.through !== true)
                      .map(placed => {
                        const { node } = placed;
                        const lit = trace?.nodes.get(node.id);
                        return (
                          <Node
                            active={samePick(picked, { node: node.id })}
                            down={down}
                            faded={trace !== undefined && lit === undefined}
                            share={lit === undefined || node.ms <= 0 ? 1 : Math.min(1, lit / node.ms)}
                            graph={graph}
                            key={node.id}
                            above={above.get(node.id)}
                            label={labelOf(placed)}
                            labelTop={tops.get(node.id)?.top}
                            onActivate={() => {
                              setPicked(previous =>
                                samePick(previous, { node: node.id }) ? undefined : { node: node.id },
                              );
                            }}
                            onPoint={on => setPoint(on ? { node: node.id } : undefined)}
                            placed={placed}
                            shade={shades.get(node.id) ?? 72}
                            stripe={`fy-sk-stripe-${id}`}
                          />
                        );
                      })}
                  </g>
                </g>
                {(down ? [] : graph.words).map((word, index) => (
                  <text className="fy-sk-head" key={word} x={index * layout.step} y={12}>
                    {word}
                  </text>
                ))}
                <defs>
                  <pattern
                    height="6"
                    id={`fy-sk-stripe-${id}`}
                    patternTransform="rotate(45)"
                    patternUnits="userSpaceOnUse"
                    width="6"
                  >
                    <rect fill="var(--bg)" fillOpacity="0.55" height="3" width="6" />
                  </pattern>
                </defs>
              </svg>
              {pickedMore === undefined ? null : (
                <p className="fy-sk-close">
                  <button
                    className="tm-link"
                    data-sankey-show-list=""
                    onClick={() => {
                      onShowInList(pickedMore);
                      setFocusRows(new Set((pickedMore.members ?? []).map(member => member.id)));
                    }}
                    type="button"
                  >
                    Show them in the list
                  </button>
                </p>
              )}
            </>
          )}
          <p className="fy-fl-readout" data-sankey-readout="">
            {sentence ??
              (phone && chosen === 'list' ? 'Tap a row to open it.' : 'Tap or focus a node or a flow to follow it.')}
          </p>
          {phone ? null : (
            <SankeyTree
              collapsed
              graph={graph}
              onShown={onListShown}
              onToggleParent={onToggleParent}
              onToggleRow={onToggleRow}
              rows={rows}
              shown={listShown}
            />
          )}
        </>
      )}
    </div>
  );
}

function Node({
  placed,
  label,
  labelTop,
  above,
  graph,
  down,
  active,
  faded,
  share,
  onActivate,
  onPoint,
  shade,
  stripe,
}: {
  readonly placed: PlacedNode;
  /** What it may say, cut to the room it has (none when it has none). */
  readonly label: Label | undefined;
  /** On a desktop: where the label's top is, which may be a little away from the node when its neighbours are close. */
  readonly labelTop?: number | undefined;
  /** On a phone: the short word that hangs over the bar. */
  readonly above?: { readonly x: number; readonly y: number; readonly word: string } | undefined;
  readonly graph: SankeyGraph;
  readonly down: boolean;
  readonly active: boolean;
  readonly faded: boolean;
  /** How much of the node is lit while a path is followed: the rest of its bar is dimmed. */
  readonly share: number;
  readonly onActivate: () => void;
  readonly onPoint: (on: boolean) => void;
  readonly shade: number;
  readonly stripe: string;
}) {
  const { node } = placed;
  const x = down ? placed.b : placed.a;
  const y = down ? placed.a : placed.b;
  const w = down ? placed.thickness : NODE_BAR_PX;
  const h = down ? NODE_BAR_PX : placed.thickness;
  const lines = label === undefined ? 0 : label.figures === undefined ? 1 : 2;
  // across a desktop the label sits at the node's middle when the node is tall; on a phone it hangs under the bar
  const top = down ? y + h + 3 : (labelTop ?? y + Math.max(0, (h - lines * LINE_PX) / 2));
  const left = down ? x + 1 : x + w + 5;
  // a label that has moved off its node's middle says so with a short tick
  const mid = y + h / 2;
  const labelMid = top + (lines * LINE_PX) / 2;
  const moved = !down && label !== undefined && Math.abs(labelMid - mid) > Math.max(4, h / 2);
  return (
    // biome-ignore lint/a11y/useSemanticElements: an SVG <g> cannot be a <button>; the role, the key handler and the tab stop make it one.
    <g
      aria-label={nodeSentence(graph, node)}
      className="fy-sk-node"
      data-active={active ? '' : undefined}
      data-faded={faded ? '' : undefined}
      data-node={node.id}
      onBlur={() => onPoint(false)}
      onClick={onActivate}
      onFocus={() => onPoint(true)}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onActivate();
        }
      }}
      onPointerEnter={() => onPoint(true)}
      onPointerLeave={() => onPoint(false)}
      role="button"
      tabIndex={0}
    >
      <rect
        height={h}
        rx={2}
        style={{ fill: `color-mix(in srgb, ${nodeTone(node)} ${String(shade)}%, var(--bg))` }}
        width={w}
        x={x}
        y={y}
      />
      {node.waiting ? (
        <rect fill={`url(#${stripe})`} height={h} pointerEvents="none" rx={2} width={w} x={x} y={y} />
      ) : null}
      {share < 1 ? (
        <rect
          className="fy-sk-dim"
          height={down ? h : h * (1 - share)}
          pointerEvents="none"
          width={down ? w * (1 - share) : w}
          x={down ? x + w * share : x}
          y={down ? y : y + h * share}
        />
      ) : null}
      {moved ? <line className="fy-sk-tick" x1={x + w} x2={x + w + 4} y1={mid} y2={labelMid} /> : null}
      {above === undefined ? null : (
        <text className="fy-sk-label" dominantBaseline="central" x={above.x} y={above.y}>
          {above.word}
        </text>
      )}
      {label === undefined ? null : (
        <text className="fy-sk-label" dominantBaseline="central" x={left} y={top + LINE_PX / 2}>
          {label.name}
          {label.figures === undefined ? null : (
            <tspan className="fy-sk-figures-svg" dy={LINE_PX} x={left}>
              {label.figures}
            </tspan>
          )}
        </text>
      )}
    </g>
  );
}

/** One row of the list: its name, its time and share, and a bar as wide as its share, indented under its parent. */
function SankeyTree({
  graph,
  rows,
  onToggleParent,
  onToggleRow,
  collapsed = false,
  shown: open = true,
  onShown = () => undefined,
}: {
  readonly graph: SankeyGraph;
  readonly rows: readonly SankeyRow[];
  readonly onToggleParent: (parent: string) => void;
  readonly onToggleRow: (id: string) => void;
  /** Under the diagram it is a closed table, for a screen reader and for anyone who wants figures. */
  readonly collapsed?: boolean;
  /** Whether the closed table is open, and its switch (so a button elsewhere can open it). */
  readonly shown?: boolean;
  readonly onShown?: (shown: boolean) => void;
}) {
  const shown = open;
  const body = (
    <ul className="fy-sk-tree" data-sankey-list="">
      {rows.map(row => {
        const share = percentOf(row.ms, graph.total);
        // the bar sits a few px under its own name; in a row that opens it is inside the button, so the touch height is spent under it
        const bar = (
          <span aria-hidden="true" className="fy-sk-track">
            <span
              className="fy-sk-fill"
              data-waiting={row.waiting ? '' : undefined}
              style={{ width: `${String(Math.max(1, share))}%`, ['--c' as string]: rowTone(row) }}
            />
          </span>
        );
        return (
          <li
            data-depth={row.depth}
            data-step={row.id.slice(row.id.lastIndexOf('/') + 1)}
            data-waiting={row.waiting ? '' : undefined}
            key={row.id}
            style={{ ['--depth' as string]: row.depth }}
          >
            {row.more !== undefined ? (
              <button className="tm-link fy-sk-row" onClick={() => onToggleParent(row.parent)} type="button">
                {row.name} · {atLeast(row)}
                {duration(row.ms)} · open
              </button>
            ) : row.fewer === true ? (
              <button className="tm-link fy-sk-row" onClick={() => onToggleParent(row.parent)} type="button">
                {row.name}
              </button>
            ) : row.children > 0 ? (
              <button
                aria-expanded={row.expanded}
                className="fy-sk-row fy-sk-fold"
                data-sankey-toggle={row.id}
                onClick={() => onToggleRow(row.id)}
                type="button"
              >
                <span className="fy-sk-line">
                  <span className="fy-sk-name">
                    <span aria-hidden="true" className="fy-sk-chevron">
                      {row.expanded ? '▾' : '▸'}
                    </span>
                    <span aria-hidden="true" className="fy-fl-sw" style={{ ['--c' as string]: rowTone(row) }} />
                    {row.name}
                  </span>
                  <span className="fy-sk-figures">
                    {atLeast(row)}
                    {duration(row.ms)} · {String(share)}%
                  </span>
                </span>
                {bar}
              </button>
            ) : (
              <span className="fy-sk-row" tabIndex={-1}>
                <span className="fy-sk-name">
                  <span aria-hidden="true" className="fy-fl-sw" style={{ ['--c' as string]: rowTone(row) }} />
                  {row.name}
                </span>
                <span className="fy-sk-figures">
                  {atLeast(row)}
                  {duration(row.ms)} · {String(share)}%
                </span>
              </span>
            )}
            {row.more !== undefined || row.fewer === true || row.children > 0 ? null : bar}
          </li>
        );
      })}
    </ul>
  );
  if (!collapsed) return body;
  return (
    <details
      className="fy-fl-table"
      onToggle={event => onShown((event.currentTarget as HTMLDetailsElement).open)}
      open={shown}
    >
      <summary>As a list</summary>
      {shown ? body : null}
    </details>
  );
}

const rowTone = (row: SankeyRow): string => (row.kind === undefined ? 'var(--fg-soft)' : KIND_TONE[row.kind]);
