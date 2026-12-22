/**
 * THE SANKEY OF TIME: ferrets > kind of work > command word > program, a flow as thick as the time it took. Our own SVG; the
 * layout is `sankey-model.ts`. Hover, tap and focus say the amount and the share; a column with more than twelve nodes shows the
 * largest and one "N more" node that opens. On a phone it runs top to bottom, or, when that is the better picture, as a readable
 * list: the same facts either way (and the list is what a screen reader reads).
 *
 * It covers the whole time, not the part zoomed to, and says so; over a pack the time of ferrets side by side adds up to more
 * than the clock, and says that too.
 */
import { useId, useMemo, useRef, useState } from 'react';
import { SegmentedChoice } from '@ferretry/app/ui';
import { useBoxWidth } from './use-box-width.ts';
import { formatDuration } from './format.ts';
import { percentOf } from './flame-model.ts';
import {
  COLUMN_WORDS,
  layoutSankey,
  NODE_BAR_PX,
  nodeTone,
  type PlacedNode,
  ribbonPath,
  type SankeyGraph,
  type SankeyNode,
  type SankeyRow,
} from './sankey-model.ts';
import { KIND_TONE, KIND_WORD } from './time-model.ts';

const PHONE_BELOW_PX = 560;
/** How tall the picture is: across the columns on a desktop, along them on a phone. */
const ACROSS_DESKTOP = 360;
const FLOW_PHONE = 560;

export type SankeyLook = 'diagram' | 'list';

const LOOKS = [
  { value: 'list', label: 'List' },
  { value: 'diagram', label: 'Diagram' },
] as const;

/** What a label may take: the room to the next node in its column, in pixels; a name is cut with "…" before it reaches the next. */
const GLYPH_PX = 6;
const labelFits = (name: string, room: number, down: boolean): string => {
  const chars = Math.floor((room - 2) / GLYPH_PX);
  if (chars < (down ? 3 : 2) || (!down && room < 12)) return '';
  const limit = Math.min(chars, 22);
  return name.length <= limit ? name : `${name.slice(0, Math.max(1, limit - 1))}…`;
};

/** The words for one node: its name, its column, its time and its share of all the time drawn. */
export const nodeReadout = (graph: SankeyGraph, node: SankeyNode): string => {
  const column = COLUMN_WORDS[node.column].toLowerCase();
  const kind = node.kind === undefined || node.column === 1 ? '' : ` · ${KIND_WORD[node.kind]}`;
  const wait = node.waiting ? ' · waiting' : '';
  const end = node.out < node.ms ? `, ${formatDuration(node.ms - node.out)} ends here` : '';
  const more = node.more === undefined ? '' : ' · open the column to see each one';
  return `${node.name} (${column})${kind}${wait} · ${formatDuration(node.ms)}, ${String(percentOf(node.ms, graph.total))}% of ${graph.ferrets > 1 ? 'the ferret time' : 'the time'}${end}${more}`;
};

export function SankeyView({
  graph,
  rows,
  onOpenParent,
  onToggleRow,
  onOpen,
  look,
  onLook,
  scope,
}: {
  readonly graph: SankeyGraph;
  /** The same sum as a tree, for the list. */
  readonly rows: readonly SankeyRow[];
  readonly onOpenParent: (parent: string) => void;
  /** Opens or closes one row of the list. */
  readonly onToggleRow: (id: string) => void;
  readonly onOpen: (column: number) => void;
  /** `undefined` chooses by width: the list on a phone (the diagram is one tap away), the diagram with the list under it elsewhere. */
  readonly look: SankeyLook | undefined;
  readonly onLook: (look: SankeyLook) => void;
  /** The one line that says what it covers. */
  readonly scope: string;
}) {
  const host = useRef<HTMLDivElement | null>(null);
  const width = useBoxWidth(host);
  const id = useId().replaceAll(':', '');
  const measured = width > 0 ? width : 640;
  const phone = measured < PHONE_BELOW_PX;
  const [active, setActive] = useState<string | undefined>(undefined);
  const down = phone;
  const flow = down ? FLOW_PHONE : measured;
  const across = down ? Math.max(120, measured) : ACROSS_DESKTOP;
  const layout = useMemo(
    () => layoutSankey(graph, down ? FLOW_PHONE : measured, down ? Math.max(120, measured) : ACROSS_DESKTOP),
    [graph, down, measured],
  );
  const shown = active === undefined ? undefined : layout.byId.get(active)?.node;
  // the room each label has: up to the next node of its column (or the end), so a name is cut before it runs into the next one
  const rooms = useMemo(() => {
    const out = new Map<string, number>();
    for (let column = 0; column < 4; column += 1) {
      const nodes = layout.nodes.filter(placed => placed.node.column === column).sort((a, b) => a.b - b.b);
      nodes.forEach((placed, index) => {
        const next = nodes[index + 1];
        out.set(placed.node.id, (next === undefined ? across : next.b) - placed.b - 2);
      });
    }
    return out;
  }, [layout, across]);
  const chosen: SankeyLook = look ?? (phone ? 'list' : 'diagram');
  const empty = graph.total <= 0;
  if (empty)
    return (
      <p className="tm-cap" data-sankey-empty="">
        Nothing to draw: everything is left out. Tick a kind above to see it.
      </p>
    );
  return (
    <div className="fy-sk" data-sankey="" ref={host}>
      <p className="tm-mut" data-sankey-scope="">
        {scope}
      </p>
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
        <SankeyTree graph={graph} onOpenParent={onOpenParent} onToggleRow={onToggleRow} rows={rows} />
      ) : (
        <>
          {down ? (
            <p className="tm-mut" data-sankey-order="">
              Top to bottom: {COLUMN_WORDS.join(', then ')}.
            </p>
          ) : (
            <div className="fy-sk-cols">
              {COLUMN_WORDS.map(word => (
                <span key={word}>{word}</span>
              ))}
            </div>
          )}
          <svg
            aria-label="Where the time went, as flows"
            height={down ? flow : across}
            role="group"
            viewBox={down ? `0 0 ${String(across)} ${String(flow)}` : `0 0 ${String(flow)} ${String(across)}`}
            width={down ? across : flow}
          >
            <g className="fy-sk-links">
              {layout.links.map(link => {
                const from = layout.byId.get(link.link.from)?.node;
                const to = layout.byId.get(link.link.to)?.node;
                return (
                  <path
                    className="fy-sk-link"
                    d={ribbonPath(layout, link, down, { flow, across })}
                    data-active={active === link.link.from || active === link.link.to ? '' : undefined}
                    key={`${link.link.from}>${link.link.to}`}
                    style={{ ['--c' as string]: from === undefined ? 'var(--fg-soft)' : nodeTone(to ?? from) }}
                  >
                    <title>{`${from?.name ?? ''} to ${to?.name ?? ''} · ${formatDuration(link.link.ms)}, ${String(percentOf(link.link.ms, graph.total))}%`}</title>
                  </path>
                );
              })}
            </g>
            <g className="fy-sk-nodes">
              {layout.nodes.map(placed => (
                <Node
                  active={active === placed.node.id}
                  down={down}
                  graph={graph}
                  key={placed.node.id}
                  onActive={setActive}
                  onOpen={onOpen}
                  placed={placed}
                  room={rooms.get(placed.node.id) ?? 0}
                  stripe={`fy-sk-stripe-${id}`}
                />
              ))}
            </g>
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
        </>
      )}
      <p className="fy-fl-readout" data-sankey-readout="">
        {shown === undefined ? 'Point at a flow or a node, or tap it.' : nodeReadout(graph, shown)}
      </p>
      {graph.leftOutMs > 0 ? (
        <p className="tm-cap" data-sankey-left-out="">
          Left out: {formatDuration(graph.leftOutMs)}.
        </p>
      ) : null}
      {phone ? null : (
        <SankeyTree collapsed graph={graph} onOpenParent={onOpenParent} onToggleRow={onToggleRow} rows={rows} />
      )}
    </div>
  );
}

function Node({
  placed,
  room,
  graph,
  down,
  active,
  onActive,
  onOpen,
  stripe,
}: {
  readonly placed: PlacedNode;
  /** Pixels to the next node of the column: what its label may take. */
  readonly room: number;
  readonly graph: SankeyGraph;
  readonly down: boolean;
  readonly active: boolean;
  readonly onActive: (id: string | undefined) => void;
  readonly onOpen: (column: number) => void;
  readonly stripe: string;
}) {
  const { node } = placed;
  const x = down ? placed.b : placed.a;
  const y = down ? placed.a : placed.b;
  const w = down ? placed.thickness : NODE_BAR_PX;
  const h = down ? NODE_BAR_PX : placed.thickness;
  const label = labelFits(node.name, room, down);
  return (
    <g
      aria-label={nodeReadout(graph, node)}
      className="fy-sk-node"
      data-active={active ? '' : undefined}
      data-node={node.id}
      onBlur={() => onActive(undefined)}
      onClick={() => {
        onActive(node.id);
        if (node.more !== undefined) onOpen(node.column);
      }}
      onFocus={() => onActive(node.id)}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          if (node.more !== undefined) onOpen(node.column);
        }
      }}
      onPointerEnter={() => onActive(node.id)}
      onPointerLeave={() => onActive(undefined)}
      role="button"
      tabIndex={0}
    >
      <rect
        height={h}
        rx={2}
        style={{ fill: `color-mix(in srgb, ${nodeTone(node)} 70%, var(--bg))` }}
        width={w}
        x={x}
        y={y}
      />
      {node.waiting ? (
        <rect fill={`url(#${stripe})`} height={h} pointerEvents="none" rx={2} width={w} x={x} y={y} />
      ) : null}
      {label !== '' ? (
        <text
          className="fy-sk-label"
          dominantBaseline="central"
          textAnchor={!down && node.column === 3 ? 'end' : 'start'}
          x={down ? x + 4 : node.column === 3 ? x - 4 : x + w + 4}
          y={down ? y + h + 10 : y + Math.min(h / 2, 12)}
        >
          {label}
        </text>
      ) : null}
    </g>
  );
}

/** One row of the list: its name, its time and share, and a bar as wide as its share, indented under its parent. */
function SankeyTree({
  graph,
  rows,
  onOpenParent,
  onToggleRow,
  collapsed = false,
}: {
  readonly graph: SankeyGraph;
  readonly rows: readonly SankeyRow[];
  readonly onOpenParent: (parent: string) => void;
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
              <button className="tm-link fy-sk-row" onClick={() => onOpenParent(row.parent)} type="button">
                {row.name} · {formatDuration(row.ms)} · open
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
                  {formatDuration(row.ms)} · {String(share)}%
                </span>
              </button>
            ) : (
              <span className="fy-sk-row">
                <span className="fy-sk-name">
                  <span aria-hidden="true" className="fy-fl-sw" style={{ ['--c' as string]: rowTone(row) }} />
                  {row.name}
                </span>
                <span className="fy-sk-figures">
                  {formatDuration(row.ms)} · {String(share)}%
                </span>
              </span>
            )}
            <span aria-hidden="true" className="fy-sk-track">
              <span
                className="fy-sk-fill"
                data-waiting={row.waiting ? '' : undefined}
                style={{ width: `${String(Math.max(1, share))}%`, ['--c' as string]: rowTone(row) }}
              />
            </span>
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
