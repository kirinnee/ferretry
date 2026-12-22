/**
 * WHO STARTED WHOM: a tree read top to bottom, one dot per node with its area (not its radius) in proportion to its value.
 * A node whose value is unknown is a hollow dot of the smallest size, never a zero. A line runs down from a parent and then
 * across into its child, so it never crosses a label. At most 40 nodes are drawn, the largest first, and every ancestor of a
 * drawn node is drawn with it so a lineage is never cut; the rest are counted. Links that name a node not in the list are
 * ignored, a cycle cannot loop, and a node with two parents keeps the first. The same facts are in a list for a screen reader.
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
  /** Nodes the page knows of but did not hand over, counted with the ones left undrawn. */
  readonly more?: number;
}

const MAX_NODES = 40;
const INDENT = 18;
const ROW = 22;
const R_MIN = 3;
const R_MAX = 9;
const LABEL_CHARS = 16;
const CHAR = 6.4;

const clip = (text: string): string => (text.length > LABEL_CHARS ? `${text.slice(0, LABEL_CHARS - 1)}…` : text);

interface Placed {
  readonly node: LinkGraphNode;
  readonly depth: number;
  readonly row: number;
  readonly parent: string | null;
}

const parentsOf = (nodes: readonly LinkGraphNode[], links: readonly LinkGraphLink[]): ReadonlyMap<string, string> => {
  const known = new Set(nodes.map(node => node.id));
  const parentOf = new Map<string, string>();
  for (const link of links) {
    if (known.has(link.from) && known.has(link.to) && link.from !== link.to && !parentOf.has(link.to)) {
      parentOf.set(link.to, link.from);
    }
  }
  return parentOf;
};

/** The 40 largest nodes plus every ancestor of one of them (a cycle stops at a node already taken). */
const choose = (nodes: readonly LinkGraphNode[], links: readonly LinkGraphLink[]): readonly LinkGraphNode[] => {
  const parentOf = parentsOf(nodes, links);
  const byId = new Map(nodes.map(node => [node.id, node]));
  const taken = new Set<string>();
  const take = (id: string): void => {
    for (let at: string | undefined = id; at !== undefined && !taken.has(at); at = parentOf.get(at)) taken.add(at);
  };
  const largest = [...nodes].sort((a, b) => (b.value ?? -1) - (a.value ?? -1)).slice(0, MAX_NODES);
  for (const node of largest) take(node.id);
  return nodes.filter(node => taken.has(node.id) && byId.has(node.id));
};

/** One row per node in reading order, indented by depth. */
const layout = (nodes: readonly LinkGraphNode[], links: readonly LinkGraphLink[]): readonly Placed[] => {
  const parentOf = parentsOf(nodes, links);
  const placed: Placed[] = [];
  const seen = new Set<string>();
  const visit = (node: LinkGraphNode, depth: number, parent: string | null): void => {
    // Reserve the node first so a cycle that returns here stops.
    seen.add(node.id);
    placed.push({ node, depth, row: placed.length, parent });
    for (const child of nodes)
      if (parentOf.get(child.id) === node.id && !seen.has(child.id)) visit(child, depth + 1, node.id);
  };
  for (const node of nodes) if (!parentOf.has(node.id)) visit(node, 0, null);
  // What is left sits on a cycle with no root: its first node starts it.
  for (const node of nodes) if (!seen.has(node.id)) visit(node, 0, null);
  return placed;
};

export function LinkGraph({ title, nodes, links, format, more = 0 }: LinkGraphProps) {
  const drawn = choose(nodes, links);
  const left = nodes.length - drawn.length + more;
  const placed = layout(drawn, links);
  const byId = new Map(placed.map(item => [item.node.id, item]));
  const text = (item: Placed): string => `${clip(item.node.label)}  ${clip(item.node.text)}`;
  const x = (depth: number): number => R_MAX + depth * INDENT;
  const y = (row: number): number => 4 + ROW / 2 + row * ROW;
  const width = Math.ceil(Math.max(0, ...placed.map(item => x(item.depth) + R_MAX + 6 + text(item).length * CHAR)));
  const height = placed.length * ROW + 8;
  // The scale is the largest value of everything handed over, not only of what is drawn.
  const top = Math.max(0, ...nodes.map(node => node.value ?? 0));
  const radius = (node: LinkGraphNode): number =>
    node.value === null || top <= 0 ? R_MIN : Math.max(R_MIN, R_MAX * Math.sqrt(node.value / top));
  return (
    <figure className="m-0 grid min-w-0 gap-sm" data-link-graph="">
      <figcaption className="text-cell font-semibold text-fg">{title}</figcaption>
      <svg
        aria-hidden="true"
        className="h-auto max-w-full justify-self-start"
        style={{ width }}
        viewBox={`0 0 ${String(width)} ${String(height)}`}
      >
        {placed.map(item => {
          const parent = item.parent === null ? undefined : byId.get(item.parent);
          if (parent === undefined) return null;
          return (
            <path
              d={`M${String(x(parent.depth))},${String(y(parent.row))}V${String(y(item.row))}H${String(x(item.depth))}`}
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
              <text fill="var(--fg)" fontSize={11} x={x(item.depth) + R_MAX + 5} y={y(item.row) + 4}>
                {clip(item.node.label)}
                <tspan dx={8} fill="var(--muted)">
                  {clip(item.node.text)}
                </tspan>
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
