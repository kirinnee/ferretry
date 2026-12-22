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
import { type ReactNode, useId, useMemo, useRef, useState } from 'react';
import { SegmentedChoice } from '@ferretry/app/ui';
import { useBoxWidth } from './use-box-width.ts';
import { percentOf } from './flame-model.ts';
import {
  fitLabel,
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
  COLUMN_WORDS,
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
const ACROSS_MAX = 720;
/** What a node of the most crowded column is given: room for its name and, under it, its figures. */
const PER_NODE_PX = 32;
/** The room for the column headings over the picture (on a phone, over each level). */
const HEAD_PX = 22;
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
  onOpen,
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
  /** Opens a column of the diagram, or closes it again. */
  readonly onOpen: (column: number) => void;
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
  const down = phone;
  const flow = down ? FLOW_PHONE : measured;
  const crowded = Math.max(0, ...graph.columns.map(column => column.length));
  const across = down
    ? Math.max(120, measured)
    : Math.min(ACROSS_MAX, Math.max(ACROSS_MIN, 30 + crowded * PER_NODE_PX));
  const tail = down ? PHONE_TAIL : Math.min(150, Math.round(measured * 0.2));
  const layout = useMemo(() => layoutSankey(graph, flow, across, tail), [graph, flow, across, tail]);
  const shades = useMemo(() => {
    const out = new Map<string, number>();
    for (const column of graph.columns)
      column.filter(node => node.through !== true).forEach((node, index) => out.set(node.id, shadeOf(index)));
    return out;
  }, [graph]);
  // what is followed: a pointer or focus on it for a moment, or a tap that holds it
  const on = point ?? picked;
  const trace = useMemo(() => (on === undefined ? undefined : traceOf(graph, on)), [graph, on]);
  const sentence = on === undefined ? undefined : pickSentence(graph, on);
  const chosen: SankeyLook = look ?? (phone ? 'list' : 'diagram');
  // one host box in every state, so its width is measured once and stays right when a kind is brought back
  const empty = graph.total <= 0;
  const labelOf = (placed: PlacedNode): Label | undefined => {
    const peers = layout.nodes
      .filter(each => each.node.column === placed.node.column && each.node.through !== true)
      .sort((a, b) => a.b - b.b);
    const next = peers[peers.indexOf(placed) + 1];
    const room = Math.max(0, (next === undefined ? across : next.b) - placed.b);
    const lastColumn = graph.columns.findIndex(column => column.includes(placed.node)) === graph.columns.length - 1;
    const figures = figuresOf(graph, placed.node);
    return down
      ? // on a phone a name that does not fit is not drawn at all: a tap says it
        fitLabel(
          placed.node.name,
          figures,
          Math.min(room, across - placed.b - 2),
          lastColumn ? tail - 4 : layout.step - NODE_BAR_PX - 6,
          false,
        )
      : fitLabel(placed.node.name, figures, lastColumn ? tail - 10 : layout.step - NODE_BAR_PX - 14, room);
  };
  const flowKey = (link: { from: string; to: string }): string => linkKey(link);
  return (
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
          Nothing to draw: everything is left out. Use Filter to bring a kind back.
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
          {phone && chosen === 'list' ? (
            <SankeyTree graph={graph} onToggleParent={onToggleParent} onToggleRow={onToggleRow} rows={rows} />
          ) : (
            <>
              <svg
                aria-label="Where the time went, as flows"
                data-following={trace === undefined ? undefined : ''}
                height={(down ? flow : across) + HEAD_PX}
                role="group"
                viewBox={`0 0 ${String(down ? across : flow)} ${String((down ? flow : across) + HEAD_PX)}`}
                width={down ? across : flow}
              >
                <g transform={`translate(0 ${String(HEAD_PX)})`}>
                  <g className="fy-sk-links">
                    {layout.links.map(link => {
                      const from = layout.byId.get(link.link.from)?.node;
                      const to = layout.byId.get(link.link.to)?.node;
                      const key = flowKey(link.link);
                      const shade = shades.get(link.link.to) ?? 72;
                      const d = ribbonPath(layout, link, down, { flow, across });
                      // only the picked share of a flow is lit: the rest of its band stays soft
                      const lit = trace?.links.get(key);
                      const part = lit !== undefined && lit < link.link.ms;
                      const tone = from === undefined || to === undefined ? 'var(--fg-soft)' : nodeTone(to);
                      return (
                        <g data-faded={trace !== undefined && lit === undefined ? '' : undefined} key={key}>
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
                            label={labelOf(placed)}
                            onActivate={() => {
                              if (node.more !== undefined) onOpen(node.column);
                              else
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
                {graph.columns.map((column, index) => (
                  <text
                    className="fy-sk-head"
                    key={graph.words[index]}
                    x={down ? 0 : index * layout.step}
                    y={down ? index * layout.step + 14 : 12}
                  >
                    {graph.words[index]}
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
              {graph.closable.length === 0 ? null : (
                <p className="fy-sk-close">
                  {graph.closable.map(column => (
                    <button className="tm-link" key={column} onClick={() => onOpen(column)} type="button">
                      Show fewer in “{COLUMN_WORDS[column]}”
                    </button>
                  ))}
                </p>
              )}
            </>
          )}
          <p className="fy-fl-readout" data-sankey-readout="">
            {sentence ??
              (phone && chosen === 'list' ? 'Tap a row to open it.' : 'Tap or focus a node or a flow to follow it.')}
          </p>
          {phone ? null : (
            <SankeyTree collapsed graph={graph} onToggleParent={onToggleParent} onToggleRow={onToggleRow} rows={rows} />
          )}
        </>
      )}
    </div>
  );
}

function Node({
  placed,
  label,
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
  const top = down ? y + h + 3 : y + Math.max(0, (h - lines * LINE_PX) / 2);
  const left = down ? x + 1 : x + w + 5;
  return (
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
}: {
  readonly graph: SankeyGraph;
  readonly rows: readonly SankeyRow[];
  readonly onToggleParent: (parent: string) => void;
  readonly onToggleRow: (id: string) => void;
  /** Under the diagram it is a closed table, for a screen reader and for anyone who wants figures. */
  readonly collapsed?: boolean;
}) {
  const [shown, setShown] = useState(!collapsed);
  const body = (
    <ul className="fy-sk-tree" data-sankey-list="">
      {rows.map(row => {
        const share = percentOf(row.ms, graph.total);
        return (
          <li
            data-depth={row.depth}
            data-waiting={row.waiting ? '' : undefined}
            key={row.id}
            style={{ ['--depth' as string]: row.depth }}
          >
            {row.more !== undefined ? (
              <button className="tm-link fy-sk-row" onClick={() => onToggleParent(row.parent)} type="button">
                {row.name} · {duration(row.ms)} · open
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
              </button>
            ) : (
              <span className="fy-sk-row">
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
            {row.more !== undefined || row.fewer === true ? null : (
              <span aria-hidden="true" className="fy-sk-track">
                <span
                  className="fy-sk-fill"
                  data-waiting={row.waiting ? '' : undefined}
                  style={{ width: `${String(Math.max(1, share))}%`, ['--c' as string]: rowTone(row) }}
                />
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
  if (!collapsed) return body;
  return (
    <details className="fy-fl-table" onToggle={event => setShown((event.currentTarget as HTMLDetailsElement).open)}>
      <summary>As a list</summary>
      {shown ? body : null}
    </details>
  );
}

const rowTone = (row: SankeyRow): string => (row.kind === undefined ? 'var(--fg-soft)' : KIND_TONE[row.kind]);
