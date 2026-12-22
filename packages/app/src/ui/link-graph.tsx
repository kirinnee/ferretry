/**
 * WHO STARTED WHOM: a tree read left to right, one dot per node with its area (not its radius) in proportion to its value.
 * A node whose value is unknown is a hollow dot of the smallest size, never a zero. At most 40 nodes are drawn and the rest
 * are counted. Links that name a node not in the list are ignored, a cycle cannot loop, and a node with two parents keeps
 * the first. The same facts are in a list for a screen reader.
 */
import { vizTone } from './viz-tone.ts';

export interface LinkGraphNode {
  readonly id: string;
  readonly label: string;
  readonly value: number | null;
  /** The exact words for the value. */
  readonly text: string;
  /** A CSS colour. */
  readonly tone?: string;
}

export interface LinkGraphLink {
  readonly from: string;
  readonly to: string;
  readonly text?: string;
}

export interface LinkGraphProps {
  readonly title: string;
  readonly nodes: readonly LinkGraphNode[];
  readonly links: readonly LinkGraphLink[];
  /** Words for the largest value, in the scale line. */
  readonly format: (value: number) => string;
}

const MAX_NODES = 40;
const COLUMN = 92;
const ROW = 34;
const R_MIN = 3;
const R_MAX = 9;
const LABEL_CHARS = 13;

const clip = (text: string): string => (text.length > LABEL_CHARS ? `${text.slice(0, LABEL_CHARS - 1)}…` : text);

interface Placed {
  readonly node: LinkGraphNode;
  readonly depth: number;
  readonly row: number;
  readonly parent: string | null;
}

/** Depth by walking from the roots; leaves take the next row and a parent sits at the middle of its children. */
const layout = (nodes: readonly LinkGraphNode[], links: readonly LinkGraphLink[]): readonly Placed[] => {
  const known = new Set(nodes.map(node => node.id));
  const parentOf = new Map<string, string>();
  for (const link of links) {
    if (known.has(link.from) && known.has(link.to) && link.from !== link.to && !parentOf.has(link.to)) {
      parentOf.set(link.to, link.from);
    }
  }
  const childrenOf = (id: string): readonly LinkGraphNode[] => nodes.filter(node => parentOf.get(node.id) === id);
  const placed = new Map<string, Placed>();
  let nextRow = 0;
  const visit = (node: LinkGraphNode, depth: number, parent: string | null): number => {
    // Reserve the node first so a cycle that returns here stops.
    placed.set(node.id, { node, depth, row: -1, parent });
    const rows = childrenOf(node.id)
      .filter(child => !placed.has(child.id))
      .map(child => visit(child, depth + 1, node.id));
    const row = rows.length === 0 ? nextRow++ : ((rows[0] ?? 0) + (rows.at(-1) ?? 0)) / 2;
    placed.set(node.id, { node, depth, row, parent });
    return row;
  };
  for (const node of nodes) if (!parentOf.has(node.id)) visit(node, 0, null);
  // What is left sits on a cycle with no root: its first node starts it.
  for (const node of nodes) if (!placed.has(node.id)) visit(node, 0, null);
  return [...placed.values()];
};

export function LinkGraph({ title, nodes, links, format }: LinkGraphProps) {
  const drawn = nodes.slice(0, MAX_NODES);
  const left = nodes.length - drawn.length;
  const placed = layout(drawn, links);
  const byId = new Map(placed.map(item => [item.node.id, item]));
  const columns = Math.max(0, ...placed.map(item => item.depth)) + 1;
  const rows = Math.max(1, ...placed.map(item => item.row + 1));
  const width = columns * COLUMN + 24;
  const height = rows * ROW + 8;
  const top = Math.max(0, ...drawn.map(node => node.value ?? 0));
  const radius = (node: LinkGraphNode): number =>
    node.value === null || top <= 0 ? R_MIN : Math.max(R_MIN, R_MAX * Math.sqrt(node.value / top));
  const x = (depth: number): number => R_MAX + depth * COLUMN;
  const y = (row: number): number => 4 + ROW / 2 + row * ROW;
  return (
    <figure className="m-0 grid min-w-0 gap-sm" data-link-graph="">
      <figcaption className="text-cell font-semibold text-fg">{title}</figcaption>
      <svg
        aria-hidden="true"
        className="h-auto w-full justify-self-start"
        style={{ maxWidth: width }}
        viewBox={`0 0 ${String(width)} ${String(height)}`}
      >
        {placed.map(item => {
          const parent = item.parent === null ? undefined : byId.get(item.parent);
          if (parent === undefined) return null;
          const middle = (x(parent.depth) + x(item.depth)) / 2;
          return (
            <path
              d={`M${String(x(parent.depth))},${String(y(parent.row))}H${String(middle)}V${String(y(item.row))}H${String(x(item.depth))}`}
              fill="none"
              key={item.node.id}
              stroke="var(--border-strong)"
              strokeWidth={1}
            />
          );
        })}
        {placed.map(item => {
          const tone = item.node.tone ?? vizTone(0);
          const hollow = item.node.value === null;
          return (
            <g key={item.node.id}>
              <title>{`${item.node.label}: ${item.node.text}`}</title>
              <circle
                cx={x(item.depth)}
                cy={y(item.row)}
                fill={hollow ? 'var(--bg)' : tone}
                r={radius(item.node)}
                stroke={tone}
                strokeWidth={1.5}
              />
              <text fill="var(--fg)" fontSize={10} x={x(item.depth) + R_MAX + 4} y={y(item.row) - 1}>
                {clip(item.node.label)}
              </text>
              <text fill="var(--muted)" fontSize={9} x={x(item.depth) + R_MAX + 4} y={y(item.row) + 9}>
                {clip(item.node.text)}
              </text>
            </g>
          );
        })}
      </svg>
      <ul className="sr-only">
        {placed.map(item => (
          <li key={item.node.id}>
            {item.node.label}: {item.node.text}
            {item.parent === null ? '' : `, started by ${byId.get(item.parent)?.node.label ?? item.parent}`}
          </li>
        ))}
      </ul>
      <p className="m-0 text-meta text-muted">
        Dot area shows the value{top > 0 ? `, the largest being ${format(top)}` : ''}; a hollow dot has no known value.
        {left > 0 ? ` ${String(left)} more ${left === 1 ? 'is' : 'are'} not drawn.` : ''}
      </p>
    </figure>
  );
}
