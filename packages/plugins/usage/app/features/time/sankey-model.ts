/**
 * THE SANKEY OF TIME: where the time went, as flows. Pure and total, like the flame chart's model, and from the same exact sum
 * (`breakdown`), so the two pictures and the filters always agree.
 *
 * FOUR FIXED COLUMNS: ferret > kind of work > command word (or the tool) > program (`bun`, `gh`: the masked short name Time already
 * sends). A flow's width is time. Over a pack every ferret is a node of the first column; over one ferret that column is one node.
 * Ferrets run side by side, so over a pack the widths add up to "ferret time", which is longer than the clock; the page says so.
 *
 * OUR OWN LAYOUT, NO LIBRARY: four fixed columns need nothing of a general graph layout (no cycles, no column search, no
 * relaxation), so this is a few dozen lines instead of `d3-sankey` and its two packages. At most {@link MAX_NODES} nodes a
 * column: the rest are one "N more" node that opens. A flow that ends early (a name nobody recorded) ends in its last node.
 *
 * Only fixed words, numbers and the masked names Time already sends.
 */
import type { TimeBreakdownRow, TimeKind, TimePack } from '../../../contract/index.ts';
import { isLeftOut, type Filters, programOf } from './flame-model.ts';
import { commandWord, KIND_TONE, KIND_WORD } from './time-model.ts';

/** The most nodes one column draws before the rest fold into "N more". */
export const MAX_NODES = 12;

/** A node under this share of all the time is too thin to carry a label: it joins "N more" (a lone one stays, it is not worth a "1 more"). */
export const MIN_SHARE = 0.02;

export const COLUMN_WORDS = ['Ferrets', 'Kind of work', 'Command or tool', 'Program'] as const;

export interface SankeyNode {
  readonly id: string;
  readonly column: 0 | 1 | 2 | 3;
  readonly name: string;
  readonly kind: TimeKind | undefined;
  /** Time in it: what flows in (what flows out of the first column). */
  readonly ms: number;
  /** Time that flows on to the next column. The rest ends here. */
  readonly out: number;
  /** Set on a "N more" node: how many nodes it stands for. */
  readonly more?: number;
  readonly waiting: boolean;
}

export interface SankeyLink {
  readonly from: string;
  readonly to: string;
  readonly ms: number;
}

export interface SankeyGraph {
  readonly columns: readonly (readonly SankeyNode[])[];
  readonly links: readonly SankeyLink[];
  readonly total: number;
  /** Time the filters left out, and whether the picture is of several ferrets (their time adds up past the clock). */
  readonly leftOutMs: number;
  readonly ferrets: number;
}

/** One cell of the sum with the ferret it belongs to (`undefined` for the one ferret of a single page). */
export interface SankeyInput {
  readonly ferret: string | undefined;
  readonly name: string;
  readonly rows: readonly TimeBreakdownRow[];
}

/** The shell tool's name says nothing the program does not; a non-shell tool is its own second-level word. */
const SHELL_TOOL = /^(bash|shell|exec_command|local_shell|exec)$/i;

function pathOf(
  row: TimeBreakdownRow,
  ferret: { id: string; name: string },
): readonly { id: string; name: string; kind?: TimeKind }[] {
  const kindNode = { id: `k:${row.kind}`, name: KIND_WORD[row.kind], kind: row.kind };
  if (row.other === true) return [ferret, kindNode, { id: `w:${row.kind}:other`, name: 'Other names', kind: row.kind }];
  const what =
    row.command !== undefined
      ? { id: `w:${row.kind}:c:${row.command}`, name: commandWord(row.command), kind: row.kind }
      : row.tool === undefined
        ? undefined
        : {
            id: `w:${row.kind}:${SHELL_TOOL.test(row.tool) ? 'shell' : `t:${row.tool}`}`,
            name: SHELL_TOOL.test(row.tool) ? 'Commands' : row.tool,
            kind: row.kind,
          };
  if (what === undefined) return [ferret, kindNode];
  // a file name under Edit or Read is not a program, and a program that says what its command already says is drawn once
  const target = programOf(row, what.name);
  const program = target === undefined ? undefined : { id: `p:${what.id}:${target}`, name: target, kind: row.kind };
  return program === undefined ? [ferret, kindNode, what] : [ferret, kindNode, what, program];
}

/** The graph of the cells, the filters applied, at most {@link MAX_NODES} a column unless `open` says a column is open. */
export function buildSankey(
  inputs: readonly SankeyInput[],
  left: Filters,
  open: ReadonlySet<number> = new Set(),
): SankeyGraph {
  type Draft = {
    id: string;
    column: 0 | 1 | 2 | 3;
    name: string;
    kind: TimeKind | undefined;
    ms: number;
    out: number;
    waitingMs: number;
  };
  const nodes = new Map<string, Draft>();
  const links = new Map<string, { from: string; to: string; ms: number }>();
  let leftOutMs = 0;
  let total = 0;
  for (const input of inputs) {
    const ferret = { id: `f:${input.ferret ?? 'self'}`, name: input.name };
    for (const row of input.rows) {
      if (isLeftOut(left, row)) {
        leftOutMs += row.ms;
        continue;
      }
      if (row.ms <= 0) continue;
      total += row.ms;
      const path = pathOf(row, ferret);
      path.forEach((step, index) => {
        const column = index as 0 | 1 | 2 | 3;
        const draft = nodes.get(step.id) ?? {
          id: step.id,
          column,
          name: step.name,
          kind: step.kind,
          ms: 0,
          out: 0,
          waitingMs: 0,
        };
        draft.ms += row.ms;
        if (row.waiting) draft.waitingMs += row.ms;
        if (index < path.length - 1) draft.out += row.ms;
        nodes.set(step.id, draft);
        const next = path[index + 1];
        if (next !== undefined) {
          const key = `${step.id}>${next.id}`;
          const link = links.get(key) ?? { from: step.id, to: next.id, ms: 0 };
          link.ms += row.ms;
          links.set(key, link);
        }
      });
    }
  }
  const byColumn: Draft[][] = [[], [], [], []];
  for (const draft of nodes.values()) byColumn[draft.column]?.push(draft);
  const folded = new Map<string, string>();
  const columns = byColumn.map((list, column) => {
    list.sort((a, b) => b.ms - a.ms || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
    const roomy = list.filter(draft => draft.ms >= total * MIN_SHARE);
    let keep = roomy.length > MAX_NODES ? roomy.slice(0, MAX_NODES - 1) : roomy;
    if (list.length - keep.length === 1 && keep.length < MAX_NODES) keep = list;
    const shown = open.has(column) ? list : keep;
    const rest = list.slice(shown.length);
    const out: SankeyNode[] = shown.map(draft => ({
      id: draft.id,
      column: draft.column,
      name: draft.name,
      kind: draft.kind,
      ms: draft.ms,
      out: draft.out,
      waiting: draft.ms > 0 && draft.waitingMs >= draft.ms,
    }));
    if (rest.length > 0) {
      const moreId = `more:${String(column)}`;
      for (const draft of rest) folded.set(draft.id, moreId);
      out.push({
        id: moreId,
        column: column as 0 | 1 | 2 | 3,
        name: `${String(rest.length)} more`,
        kind: undefined,
        ms: rest.reduce((sum, draft) => sum + draft.ms, 0),
        out: rest.reduce((sum, draft) => sum + draft.out, 0),
        more: rest.length,
        waiting: false,
      });
    }
    return out;
  });
  const merged = new Map<string, SankeyLink>();
  for (const link of links.values()) {
    const from = folded.get(link.from) ?? link.from;
    const to = folded.get(link.to) ?? link.to;
    const key = `${from}>${to}`;
    const held = merged.get(key);
    merged.set(key, { from, to, ms: (held?.ms ?? 0) + link.ms });
  }
  return {
    columns,
    links: [...merged.values()].sort((a, b) => b.ms - a.ms || a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
    total,
    leftOutMs,
    ferrets: inputs.length,
  };
}

/** One row of the list: a node with its place in the tree, the bar is its share of all the time drawn. */
export interface SankeyRow {
  readonly id: string;
  readonly depth: 0 | 1 | 2 | 3;
  readonly name: string;
  readonly kind: TimeKind | undefined;
  readonly ms: number;
  readonly waiting: boolean;
  /** The node this one is under (`''` for a ferret). Set on every row; a "more" row opens it. */
  readonly parent: string;
  /** Set on a "N more" row: how many nodes it stands for. */
  readonly more?: number;
  /** How many nodes are under it, and whether they are shown now. A row with none is a plain line. */
  readonly children: number;
  readonly expanded: boolean;
}

/**
 * THE LIST of the same sum as an indented tree: ferret > kind of work > command or tool > program, each under ITS OWN parent (the
 * diagram merges a command across ferrets; a list under each ferret must not). At most {@link MAX_NODES} children of a parent unless
 * the parent is in `open`; the rest are one "N more" row. Same filters, same program rule, so it says what the diagram says.
 */
export function buildSankeyTree(
  inputs: readonly SankeyInput[],
  left: Filters,
  open: ReadonlySet<string> = new Set(),
  toggled: ReadonlySet<string> = new Set(),
): readonly SankeyRow[] {
  interface Draft {
    id: string;
    depth: 0 | 1 | 2 | 3;
    name: string;
    kind: TimeKind | undefined;
    ms: number;
    waitingMs: number;
    children: Map<string, Draft>;
  }
  const roots = new Map<string, Draft>();
  for (const input of inputs) {
    const ferret = { id: `f:${input.ferret ?? 'self'}`, name: input.name };
    for (const row of input.rows) {
      if (isLeftOut(left, row) || row.ms <= 0) continue;
      let level = roots;
      let trail = '';
      pathOf(row, ferret).forEach((step, index) => {
        trail = `${trail}/${step.id}`;
        const draft = level.get(trail) ?? {
          id: trail,
          depth: index as 0 | 1 | 2 | 3,
          name: step.name,
          kind: step.kind,
          ms: 0,
          waitingMs: 0,
          children: new Map<string, Draft>(),
        };
        draft.ms += row.ms;
        if (row.waiting) draft.waitingMs += row.ms;
        level.set(trail, draft);
        level = draft.children;
      });
    }
  }
  // A long list folds: the biggest ferret starts open one level (its kinds), every other row starts closed, and a tap opens the next
  // level. `toggled` holds the rows whose state is the opposite of that start.
  const biggest = [...roots.values()].sort(
    (a, b) => b.ms - a.ms || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  )[0];
  const isOpen = (draft: Draft): boolean => (draft.id === biggest?.id) !== toggled.has(draft.id);
  const out: SankeyRow[] = [];
  const walk = (level: ReadonlyMap<string, Draft>, parent: string): void => {
    const list = [...level.values()].sort(
      (a, b) => b.ms - a.ms || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    );
    const shown = open.has(parent) || list.length <= MAX_NODES ? list : list.slice(0, MAX_NODES - 1);
    for (const draft of shown) {
      out.push({
        id: draft.id,
        depth: draft.depth,
        name: draft.name,
        kind: draft.kind,
        ms: draft.ms,
        waiting: draft.ms > 0 && draft.waitingMs >= draft.ms,
        parent,
        children: draft.children.size,
        expanded: draft.children.size > 0 && isOpen(draft),
      });
      if (draft.children.size > 0 && isOpen(draft)) walk(draft.children, draft.id);
    }
    const rest = list.slice(shown.length);
    if (rest.length > 0)
      out.push({
        id: `more:${parent}`,
        depth: (list[0]?.depth ?? 0) as 0 | 1 | 2 | 3,
        name: `${String(rest.length)} more`,
        kind: undefined,
        ms: rest.reduce((sum, draft) => sum + draft.ms, 0),
        waiting: false,
        parent,
        more: rest.length,
        children: 0,
        expanded: false,
      });
  };
  walk(roots, '');
  return out;
}

/** The inputs of a pack: every lane that sent its sum. */
export const packInputs = (lanes: TimePack['lanes']): readonly SankeyInput[] =>
  lanes
    .filter(lane => lane.breakdown !== undefined)
    .map(lane => ({ ferret: lane.ferret, name: lane.name, rows: lane.breakdown ?? [] }));

export interface PlacedNode {
  readonly node: SankeyNode;
  /** Along the flow (the column's position) and across it (where the node starts and how long it is), in pixels. */
  readonly a: number;
  readonly b: number;
  readonly length: number;
  readonly thickness: number;
}

export interface PlacedLink {
  readonly link: SankeyLink;
  /** Where it leaves and enters, across the flow, and how thick it is. */
  readonly b0: number;
  readonly b1: number;
  readonly thickness: number;
}

export interface SankeyLayout {
  readonly nodes: readonly PlacedNode[];
  readonly links: readonly PlacedLink[];
  readonly byId: ReadonlyMap<string, PlacedNode>;
}

/** The thinnest a node is drawn and the gap between two: a node never vanishes, however little time it holds. */
export const NODE_MIN_PX = 4;
export const NODE_GAP_PX = 6;
/** What a node's own width is along the flow. */
export const NODE_BAR_PX = 10;

/**
 * Places the graph in a box: columns along the flow (`flow` pixels), nodes stacked across it (`across` pixels). The same numbers run
 * left to right on a desktop and top to bottom on a phone; the caller turns them into x and y.
 */
export function layoutSankey(graph: SankeyGraph, flow: number, across: number): SankeyLayout {
  const placed: PlacedNode[] = [];
  const byId = new Map<string, PlacedNode>();
  const step = (flow - NODE_BAR_PX) / 3;
  // one scale for the whole picture, so a flow is as thick where it leaves as where it arrives: the most crowded column decides
  let scale = Number.POSITIVE_INFINITY;
  for (const column of graph.columns) {
    if (column.length === 0) continue;
    const gaps = (column.length - 1) * NODE_GAP_PX;
    const sum = column.reduce((total, node) => total + Math.max(node.ms, 1), 0);
    scale = Math.min(scale, Math.max(0, across - gaps) / sum);
  }
  if (!Number.isFinite(scale)) scale = 0;
  graph.columns.forEach((column, index) => {
    const thicknesses = column.map(node => Math.max(NODE_MIN_PX, node.ms * scale));
    const used =
      thicknesses.reduce((sum, thickness) => sum + thickness, 0) + Math.max(0, column.length - 1) * NODE_GAP_PX;
    let at = Math.max(0, (across - used) / 2);
    column.forEach((node, at2) => {
      const thickness = thicknesses[at2] as number;
      const home: PlacedNode = { node, a: index * step, b: at, length: NODE_BAR_PX, thickness };
      placed.push(home);
      byId.set(node.id, home);
      at += thickness + NODE_GAP_PX;
    });
  });
  // flows leave a node in the order of the nodes they go to and arrive in the order of the nodes they come from: no crossing within a node
  const outAt = new Map<string, number>();
  const inAt = new Map<string, number>();
  const order = (id: string): number => byId.get(id)?.b ?? 0;
  const links: PlacedLink[] = [];
  for (const link of [...graph.links].sort((a, b) => order(a.to) - order(b.to) || order(a.from) - order(b.from))) {
    const from = byId.get(link.from);
    const to = byId.get(link.to);
    if (from === undefined || to === undefined) continue;
    const thickness = Math.max(1, link.ms * scale);
    const out = outAt.get(link.from) ?? 0;
    outAt.set(link.from, out + thickness);
    links.push({ link, b0: from.b + out, b1: 0, thickness });
  }
  const arrivals = [...links].sort((a, b) => order(a.link.from) - order(b.link.from));
  for (const entry of arrivals) {
    const to = byId.get(entry.link.to) as PlacedNode;
    const into = inAt.get(entry.link.to) ?? 0;
    inAt.set(entry.link.to, into + entry.thickness);
    (entry as { b1: number }).b1 = to.b + into;
  }
  return { nodes: placed, links, byId };
}

/** The path of one flow as an SVG `d` between two columns: a smooth S from the right edge of a node to the left edge of the next. */
export function ribbonPath(
  layout: SankeyLayout,
  link: PlacedLink,
  down: boolean,
  box: { readonly flow: number; readonly across: number },
): string {
  const from = layout.byId.get(link.link.from);
  const to = layout.byId.get(link.link.to);
  if (from === undefined || to === undefined) return '';
  const a0 = from.a + NODE_BAR_PX;
  const a1 = to.a;
  const mid = (a0 + a1) / 2;
  const point = (a: number, b: number): string => (down ? `${String(b)} ${String(a)}` : `${String(a)} ${String(b)}`);
  const top0 = link.b0;
  const top1 = link.b1;
  const bottom0 = link.b0 + link.thickness;
  const bottom1 = link.b1 + link.thickness;
  const clamp = (value: number): number => Math.min(Math.max(value, 0), box.across);
  return [
    `M ${point(a0, clamp(top0))}`,
    `C ${point(mid, clamp(top0))} ${point(mid, clamp(top1))} ${point(a1, clamp(top1))}`,
    `L ${point(a1, clamp(bottom1))}`,
    `C ${point(mid, clamp(bottom1))} ${point(mid, clamp(bottom0))} ${point(a0, clamp(bottom0))}`,
    'Z',
  ].join(' ');
}

/** The tone of a node: its kind's colour, a neutral for a ferret or a "more". */
export const nodeTone = (node: SankeyNode): string =>
  node.kind === undefined ? 'var(--fg-soft)' : KIND_TONE[node.kind];
