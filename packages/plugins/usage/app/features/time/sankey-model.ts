/**
 * THE SANKEY OF TIME: where the time went, as flows. Pure and total, like the flame chart's model, and from the same exact sum
 * (`breakdown`), so the two pictures and the filters always agree.
 *
 * UP TO FOUR FIXED COLUMNS: ferret > kind of work > command word (or the tool) > program (`bun`, `gh`: the masked short name Time
 * already sends). A flow's width is time. Over a pack every ferret is a node of the first column; over one ferret there is NO first
 * column (a column of one bar says nothing), and a column nobody filled is not drawn.
 * Ferrets run side by side, so over a pack the widths add up to "ferret time", which is longer than the clock; the page says so.
 *
 * OUR OWN LAYOUT, NO LIBRARY: four fixed columns need nothing of a general graph layout (no cycles, no column search, no
 * relaxation), so this is a few dozen lines instead of `d3-sankey` and its two packages. At most {@link MAX_NODES} nodes a
 * column: the rest are one "N more" node that opens. A flow that ends early (a name nobody recorded) ends in its last node.
 *
 * Only fixed words, numbers and the masked names Time already sends.
 */
import type { TimeBreakdownRow, TimeKind, TimePack } from '../../../contract/index.ts';
import { formatDuration } from './format.ts';

import { isLeftOut, type Filters, percentOf, programOf } from './flame-model.ts';
import { KIND_IN_SENTENCE } from './left-out.ts';
import { commandWord, KIND_TONE, KIND_WORD } from './time-model.ts';

/**
 * A time as this picture says it: whole minutes from five minutes up ("6 min" beside "40 min", never "6.4 min" beside them), and
 * "under 1 s" for what is there but shorter than half a second, never "0 s".
 */
export const duration = (ms: number): string =>
  ms > 0 && Math.round(ms / 1_000) === 0
    ? 'under 1 s'
    : formatDuration(ms >= 300_000 ? Math.round(ms / 60_000) * 60_000 : ms);

/** The most nodes one column draws before the rest fold into "N more". */
export const MAX_NODES = 8;

/** A node under this share of all the time is too thin to carry a label: it joins "N more" (a lone one stays, it is not worth a "1 more"). */
export const MIN_SHARE = 0.03;

export const COLUMN_WORDS = ['Ferrets', 'Kind of work', 'Type of command', 'Program or tool'] as const;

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
  /** Over a pack: the time of each ferret that went through it, largest first. Absent over one ferret and on a "N more" node. */
  readonly byFerret?: readonly { readonly name: string; readonly ms: number }[];
  /** An invisible place in the third column for a flow with no type to say: it keeps the room free, so no flow lies on another node. */
  readonly through?: true;
  /** Set on a type or a program of a kind that has an "Other names" cell: the names beyond the 200 largest were poured into it, so this is AT LEAST its time. */
  readonly floor?: true;
  /** On a "N more" node: what is folded into it, largest first. */
  readonly members?: readonly {
    readonly id: string;
    readonly name: string;
    readonly ms: number;
    readonly floor?: true;
  }[];
}

export interface SankeyLink {
  readonly from: string;
  readonly to: string;
  readonly ms: number;
}

/** One kind of cell: the nodes it passes through (as drawn) and its time. What a followed node or flow lights is added up from these. */
export interface SankeyCell {
  readonly path: readonly string[];
  readonly ms: number;
  /** The program (never a tool, never "Other names") the cell ended in, even when it is folded into a "N more" node. */
  readonly program?: string;
  /** The kind of work of the cell, kept when its kind is folded into a "N more" node. */
  readonly kind?: TimeKind;
  /** The cell is an "Other names" cell: names that were poured together, so it can hold a program bigger than any named one. */
  readonly other?: true;
}

export interface SankeyGraph {
  /** Only the columns that are drawn: no first column over one ferret, none that nobody filled. */
  readonly columns: readonly (readonly SankeyNode[])[];
  /** The heading of each drawn column. */
  readonly words: readonly string[];
  readonly links: readonly SankeyLink[];
  readonly cells: readonly SankeyCell[];
  readonly total: number;
  /** What the filters left out, by name, largest first: only what has time, never a "0 s". */
  readonly leftOut: readonly { readonly name: string; readonly ms: number; readonly floor?: true }[];
  /** Whether idle or "nothing recorded" is counted (ticked back in): then the total is no longer only work and waiting. */
  readonly idleCounted: boolean;
  /** The ferrets in the picture (their time adds up past the clock when there are several). */
  readonly ferrets: number;
}

/** One cell of the sum with the ferret it belongs to (`undefined` for the one ferret of a single page). */
export interface SankeyInput {
  readonly ferret: string | undefined;
  readonly name: string;
  readonly rows: readonly TimeBreakdownRow[];
}

/** The shell tool's name says nothing the program does not; a non-shell tool is its own last-column word. */
const SHELL_TOOL = /^(bash|shell|exec_command|local_shell|exec)$/i;

/** Commands whose word is no type of command: it is a program's name (`git`) or only repeats what its kind says (`ci`, `sleep`). */
const NO_TYPE: ReadonlySet<string> = new Set(['git', 'ci', 'sleep', 'ferret']);

/** Whether `words` already says `name` (a whole word of it, in any case): "Waiting in a sleep" says `sleep`. */
const says = (words: string, name: string): boolean =>
  words
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .includes(name.toLowerCase());

interface Step {
  readonly id: string;
  readonly name: string;
  readonly kind?: TimeKind;
  /** The invisible place a flow with no type passes in the third column. */
  readonly through?: true;
  readonly floor?: true;
  /** A tool of the ferret (Edit, Read), not a program it ran. */
  readonly tool?: true;
}

/**
 * The path of a row, in columns: the ferret, the kind of work, a TYPE of command (Tests, Type check) and, last, the PROGRAM or tool
 * (bun, gh, Edit). A flow with no type to say (gh under Waiting for CI, git, Edit) passes the third column in a place of its own
 * that is not drawn; a type that only repeats its kind ends the flow at the kind. Programs and tools are always the last column.
 */
function pathOf(row: TimeBreakdownRow, ferret: { id: string; name: string }): readonly Step[] {
  const kindNode: Step = { id: `k:${row.kind}`, name: KIND_WORD[row.kind], kind: row.kind };
  const last = (name: string, tool = false): Step => ({
    id: `p:${row.kind}:${name}`,
    name,
    kind: row.kind,
    ...(tool ? { tool: true as const } : {}),
  });
  const straight = (name: string, tool = false): readonly Step[] => {
    const to = last(name, tool);
    return [ferret, kindNode, { id: `t:${to.id}`, name: '', kind: row.kind, through: true }, to];
  };
  const typed = (typeId: string, typeName: string, program: string | undefined): readonly Step[] => {
    const type: Step = { id: `w:${row.kind}:${typeId}`, name: typeName, kind: row.kind };
    return program === undefined ? [ferret, kindNode, type] : [ferret, kindNode, type, last(program)];
  };
  if (row.other === true) return straight('Other names');
  if (row.command !== undefined) {
    if (NO_TYPE.has(row.command)) {
      const name = row.target ?? (row.command === 'git' ? 'git' : undefined);
      return name === undefined || says(KIND_WORD[row.kind], name) ? [ferret, kindNode] : straight(name);
    }
    const word = commandWord(row.command);
    return typed(`c:${row.command}`, word, programOf(row, word));
  }
  if (row.tool === undefined) return [ferret, kindNode];
  if (SHELL_TOOL.test(row.tool)) return typed('shell', 'Commands', programOf(row, 'Commands'));
  return straight(row.tool, true);
}

/** The path of a row as drawn: over one ferret the first step (the ferret) is not drawn. */
const stepsOf = (
  row: TimeBreakdownRow,
  ferret: { id: string; name: string },
  single: boolean,
  floorKeys: ReadonlySet<string>,
): readonly Step[] =>
  pathOf(row, ferret)
    // a type or a program that is named is a floor where its kind has an "Other names" cell; the cell itself, the kind and the ferret are exact
    .map((step, at) =>
      at >= 2 && step.through !== true && row.other !== true && floorKeys.has(floorKey(row))
        ? { ...step, floor: true as const }
        : step,
    )
    .slice(single ? 1 : 0);

/**
 * What an "Other names" cell makes a floor: its KIND (as the flame chart's `kindsWithOther`). A type or a program adds up both waiting
 * states, so the names of the kind are a floor whichever state the poured names were in.
 */
const floorKey = (row: Pick<TimeBreakdownRow, 'kind'>): string => row.kind;

/** The (kind, waiting) pairs that have an "Other names" cell among the cells that are counted: what is named beside them is a floor. */
const floorKeysOf = (inputs: readonly SankeyInput[], left: Filters): ReadonlySet<string> =>
  new Set(
    inputs.flatMap(input =>
      input.rows.filter(row => row.other === true && row.ms > 0 && !isLeftOut(left, row)).map(floorKey),
    ),
  );

/** "at least " for a node whose time is a floor, nothing otherwise. */
export const atLeast = (item: { readonly floor?: true | undefined }): string =>
  item.floor === true ? 'at least ' : '';

/** What the filters left out, by name: a kind by its words, a command (of a kind that is shown) by its word. Only what has time. */
function leftOutOf(rows: ReadonlyMap<string, number>, floors: ReadonlySet<string>): SankeyGraph['leftOut'] {
  return [...rows]
    .filter(([, ms]) => ms > 0)
    .map(([name, ms]) => ({ name, ms, ...(floors.has(name) ? { floor: true as const } : {}) }))
    .sort((a, b) => b.ms - a.ms || a.name.localeCompare(b.name));
}

const byTime = <T extends { ms: number; name: string; id: string }>(a: T, b: T): number =>
  b.ms - a.ms || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);

/** The graph of the cells, the filters applied, at most {@link MAX_NODES} a column: the rest are one "N more" node (the list opens them). */
export function buildSankey(inputs: readonly SankeyInput[], left: Filters): SankeyGraph {
  type Draft = {
    id: string;
    column: 0 | 1 | 2 | 3;
    name: string;
    kind: TimeKind | undefined;
    ms: number;
    out: number;
    waitingMs: number;
    ferrets: Map<string, number>;
    through: boolean;
    floor: boolean;
    /** On a through node: the last-column node its flow goes on to. */
    onto: string | undefined;
  };
  const single = inputs.length === 1;
  const shift = single ? 1 : 0;
  const nodes = new Map<string, Draft>();
  const links = new Map<string, { from: string; to: string; ms: number }>();
  const raw = new Map<
    string,
    { path: string[]; ms: number; program: string | undefined; other: boolean; kind: TimeKind }
  >();
  const names = new Map<string, string>();
  const out = new Map<string, number>();
  let total = 0;
  const outFloors = new Set<string>();
  // the diagram adds the ferrets up, so a kind that has an "Other names" cell in ANY ferret makes its names a floor (the list asks per ferret)
  const floorKeys = floorKeysOf(inputs, left);
  let idleCounted = false;
  for (const input of inputs) {
    const ferret = { id: `f:${input.ferret ?? 'self'}`, name: input.name };
    names.set(ferret.id, input.name);
    for (const row of input.rows) {
      if (isLeftOut(left, row)) {
        if (row.ms > 0) {
          const word = left.kinds.has(row.kind) ? KIND_IN_SENTENCE[row.kind] : commandWord(row.command as string);
          out.set(word, (out.get(word) ?? 0) + row.ms);
          // a command left out of a kind that has an "Other names" cell may still be partly in it
          if (!left.kinds.has(row.kind) && floorKeys.has(floorKey(row))) outFloors.add(word);
        }
        continue;
      }
      if (row.ms <= 0) continue;
      total += row.ms;
      if (row.kind === 'idle' || row.kind === 'none') idleCounted = true;
      const path = stepsOf(row, ferret, single, floorKeys);
      const finish = path.at(-1);
      const program =
        finish !== undefined && finish.id.startsWith('p:') && finish.tool !== true && finish.name !== 'Other names'
          ? finish.name
          : undefined;
      const key = `${path.map(step => step.id).join('>')}|${program ?? ''}|${row.other === true ? 'o' : ''}|${row.kind}`;
      const cell = raw.get(key) ?? {
        path: path.map(step => step.id),
        ms: 0,
        program,
        other: row.other === true,
        kind: row.kind,
      };
      cell.ms += row.ms;
      raw.set(key, cell);
      path.forEach((step, index) => {
        const column = (index + shift) as 0 | 1 | 2 | 3;
        const draft = nodes.get(step.id) ?? {
          id: step.id,
          column,
          name: step.name,
          kind: step.kind,
          ms: 0,
          out: 0,
          waitingMs: 0,
          ferrets: new Map<string, number>(),
          through: step.through === true,
          floor: step.floor === true,
          onto: step.through === true ? path[index + 1]?.id : undefined,
        };
        draft.ms += row.ms;
        // a node is a floor once any cell in it is
        if (step.floor === true) draft.floor = true;
        if (row.waiting) draft.waitingMs += row.ms;
        if (index < path.length - 1) draft.out += row.ms;
        draft.ferrets.set(ferret.id, (draft.ferrets.get(ferret.id) ?? 0) + row.ms);
        nodes.set(step.id, draft);
        const next = path[index + 1];
        if (next !== undefined) {
          const linkKey = `${step.id}>${next.id}`;
          const link = links.get(linkKey) ?? { from: step.id, to: next.id, ms: 0 };
          link.ms += row.ms;
          links.set(linkKey, link);
        }
      });
    }
  }
  const byColumn: Draft[][] = [[], [], [], []];
  for (const draft of nodes.values()) byColumn[draft.column]?.push(draft);
  const folded = new Map<string, string>();
  const built: SankeyNode[][] = [[], [], [], []];
  // the last column first: what it folds into "N more" decides what the invisible places before it fold into
  for (const column of [3, 2, 1, 0] as const) {
    const all = (byColumn[column] ?? []).sort(byTime);
    const list = all.filter(draft => !draft.through);
    const roomy = list.filter(draft => draft.ms >= total * MIN_SHARE);
    let keep = roomy.length > MAX_NODES ? roomy.slice(0, MAX_NODES - 1) : roomy;
    if (list.length - keep.length === 1 && keep.length < MAX_NODES) keep = list;
    const shown = keep;
    const rest = list.slice(shown.length);
    const drawn: SankeyNode[] = shown.map(draft => ({
      id: draft.id,
      column: draft.column,
      name: draft.name,
      kind: draft.kind,
      ms: draft.ms,
      out: draft.out,
      waiting: draft.ms > 0 && draft.waitingMs >= draft.ms,
      ...(draft.floor ? { floor: true as const } : {}),
      ...(inputs.length > 1
        ? {
            byFerret: [...draft.ferrets]
              .map(([id, ms]) => ({ name: names.get(id) as string, ms }))
              .sort((a, b) => b.ms - a.ms || a.name.localeCompare(b.name)),
          }
        : {}),
    }));
    if (rest.length > 0) {
      const moreId = `more:${String(column)}`;
      for (const draft of rest) folded.set(draft.id, moreId);
      drawn.push({
        id: moreId,
        column,
        name: `${String(rest.length)} more`,
        kind: undefined,
        ms: rest.reduce((sum, draft) => sum + draft.ms, 0),
        out: rest.reduce((sum, draft) => sum + draft.out, 0),
        more: rest.length,
        waiting: false,
        ...(rest.some(draft => draft.floor) ? { floor: true as const } : {}),
        members: rest.map(draft => ({
          id: draft.id,
          name: draft.name,
          ms: draft.ms,
          ...(draft.floor ? { floor: true as const } : {}),
        })),
      });
    }
    // an invisible place keeps its flow's room; those whose program folded into "N more" share one
    const places = all.filter(draft => draft.through);
    const folding = places.filter(draft => folded.has(draft.onto as string));
    for (const draft of places.filter(each => !folding.includes(each)))
      drawn.push({
        id: draft.id,
        column,
        name: '',
        kind: draft.kind,
        ms: draft.ms,
        out: draft.out,
        waiting: false,
        through: true,
      });
    if (folding.length > 0) {
      for (const draft of folding) folded.set(draft.id, 't:more');
      drawn.push({
        id: 't:more',
        column,
        name: '',
        kind: undefined,
        ms: folding.reduce((sum, draft) => sum + draft.ms, 0),
        out: folding.reduce((sum, draft) => sum + draft.out, 0),
        waiting: false,
        through: true,
      });
    }
    built[column] = drawn.sort(
      (a, b) =>
        Number(a.more !== undefined) - Number(b.more !== undefined) ||
        b.ms - a.ms ||
        a.name.localeCompare(b.name) ||
        a.id.localeCompare(b.id),
    );
  }
  // where the third column holds nothing but invisible places, it is not drawn, and each flow runs straight on
  const bare = (built[2] ?? []).length > 0 && (built[2] ?? []).every(node => node.through === true);
  const dropped = new Set<string>(bare ? (built[2] ?? []).map(node => node.id) : []);
  if (bare) built[2] = [];
  const idOf = (id: string): string => folded.get(id) ?? id;
  const through = new Map<string, string>();
  const merged = new Map<string, SankeyLink>();
  for (const link of links.values()) if (dropped.has(idOf(link.from))) through.set(idOf(link.from), idOf(link.to));
  for (const link of links.values()) {
    const from = idOf(link.from);
    if (dropped.has(from)) continue;
    const to = idOf(link.to);
    const at = dropped.has(to) ? (through.get(to) as string) : to;
    const key = `${from}>${at}`;
    merged.set(key, { from, to: at, ms: (merged.get(key)?.ms ?? 0) + link.ms });
  }
  const cells = new Map<string, SankeyCell>();
  for (const cell of raw.values()) {
    const path = cell.path.map(idOf).filter(id => !dropped.has(id));
    const key = `${path.join('>')}|${cell.program ?? ''}|${cell.other ? 'o' : ''}|${cell.kind}`;
    cells.set(key, {
      path,
      kind: cell.kind,
      ms: (cells.get(key)?.ms ?? 0) + cell.ms,
      ...(cell.program === undefined ? {} : { program: cell.program }),
      ...(cell.other ? { other: true as const } : {}),
    });
  }
  const drawnColumns = built.map((column, index) => ({ column, index })).filter(entry => entry.column.length > 0);
  return {
    columns: drawnColumns.map(entry => entry.column),
    words: drawnColumns.map(entry => COLUMN_WORDS[entry.index] as string),
    links: [...merged.values()].sort((a, b) => b.ms - a.ms || a.from.localeCompare(b.from) || a.to.localeCompare(b.to)),
    cells: [...cells.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([, cell]) => cell),
    total,
    leftOut: leftOutOf(out, outFloors),
    idleCounted,
    // a ferret of which nothing was read (no cell at all) is not one of those side by side
    ferrets: Math.max(inputs.filter(input => input.rows.length > 0).length, 1),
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
  /** Its real column in the diagram: 0 ferret, 1 kind, 2 type, 3 program or tool. */
  readonly column: 0 | 1 | 2 | 3;
  /** The node this one is under (`''` for a ferret). Set on every row; a "more" row opens it. */
  readonly parent: string;
  /** Set on a "N more" row: how many nodes it stands for. */
  readonly more?: number;
  /** Set on a type or a program of a kind that has an "Other names" cell: its time is at least this. */
  readonly floor?: true;
  /** Set on the row that closes an opened "N more" again. */
  readonly fewer?: true;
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
  everythingOpen = false,
): readonly SankeyRow[] {
  interface Draft {
    id: string;
    depth: 0 | 1 | 2 | 3;
    column: 0 | 1 | 2 | 3;
    name: string;
    kind: TimeKind | undefined;
    ms: number;
    waitingMs: number;
    floor: boolean;
    children: Map<string, Draft>;
  }
  const roots = new Map<string, Draft>();
  const single = inputs.length === 1;
  for (const input of inputs) {
    const floorKeys = floorKeysOf([input], left);
    const ferret = { id: `f:${input.ferret ?? 'self'}`, name: input.name };
    for (const row of input.rows) {
      if (isLeftOut(left, row) || row.ms <= 0) continue;
      let level = roots;
      let trail = '';
      let depth = 0;
      stepsOf(row, ferret, single, floorKeys).forEach((step, at) => {
        if (step.through === true) return;
        const index = depth;
        depth += 1;
        {
          trail = `${trail}/${step.id}`;
          const draft = level.get(trail) ?? {
            id: trail,
            depth: index as 0 | 1 | 2 | 3,
            column: (at + (single ? 1 : 0)) as 0 | 1 | 2 | 3,
            name: step.name,
            kind: step.kind,
            ms: 0,
            waitingMs: 0,
            floor: step.floor === true,
            children: new Map<string, Draft>(),
          };
          draft.ms += row.ms;
          if (step.floor === true) draft.floor = true;
          if (row.waiting) draft.waitingMs += row.ms;
          level.set(trail, draft);
          level = draft.children;
        }
      });
    }
  }
  // A long list folds: the biggest ferret starts open one level (its kinds), every other row starts closed, and a tap opens the next
  // level. `toggled` holds the rows whose state is the opposite of that start.
  const biggest = [...roots.values()].sort(
    (a, b) => b.ms - a.ms || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  )[0];
  const isOpen = (draft: Draft): boolean => everythingOpen || (draft.id === biggest?.id) !== toggled.has(draft.id);
  const out: SankeyRow[] = [];
  const walk = (level: ReadonlyMap<string, Draft>, parent: string): void => {
    const list = [...level.values()].sort(
      (a, b) => b.ms - a.ms || a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    );
    const shown = everythingOpen || open.has(parent) || list.length <= MAX_NODES ? list : list.slice(0, MAX_NODES - 1);
    for (const draft of shown) {
      out.push({
        id: draft.id,
        depth: draft.depth,
        column: draft.column,
        name: draft.name,
        kind: draft.kind,
        ms: draft.ms,
        waiting: draft.ms > 0 && draft.waitingMs >= draft.ms,
        ...(draft.floor ? { floor: true as const } : {}),
        parent,
        children: draft.children.size,
        expanded: draft.children.size > 0 && isOpen(draft),
      });
      if (draft.children.size > 0 && isOpen(draft)) walk(draft.children, draft.id);
    }
    const rest = list.slice(shown.length);
    const depth = (list[0]?.depth ?? 0) as 0 | 1 | 2 | 3;
    if (rest.length > 0)
      out.push({
        id: `more:${parent}`,
        depth,
        column: (list[0]?.column ?? 0) as 0 | 1 | 2 | 3,
        name: `${String(rest.length)} more`,
        kind: undefined,
        ms: rest.reduce((sum, draft) => sum + draft.ms, 0),
        waiting: false,
        ...(rest.some(draft => draft.floor) ? { floor: true as const } : {}),
        parent,
        more: rest.length,
        children: 0,
        expanded: false,
      });
    else if (open.has(parent) && list.length > MAX_NODES)
      out.push({
        id: `fewer:${parent}`,
        depth,
        column: (list[0]?.column ?? 0) as 0 | 1 | 2 | 3,
        name: 'Show fewer',
        kind: undefined,
        ms: 0,
        waiting: false,
        parent,
        fewer: true,
        children: 0,
        expanded: false,
      });
  };
  walk(roots, '');
  return out;
}

/**
 * What "Show them in the list" opens for a "N more" node of `column`: every parent that has such a row, and every row above it, so the
 * rows are on screen. The sets are the list's own (`open`: parents shown in full; `toggled`: rows whose state is the opposite of the
 * start, which has the biggest root open).
 */
export function revealMore(
  inputs: readonly SankeyInput[],
  left: Filters,
  folded: ReadonlySet<string>,
  open: ReadonlySet<string>,
  toggled: ReadonlySet<string>,
): { readonly open: ReadonlySet<string>; readonly toggled: ReadonlySet<string> } {
  const rows = buildSankeyTree(inputs, left, new Set(), new Set(), true);
  const biggest = rows.find(row => row.parent === '')?.id;
  const nextOpen = new Set(open);
  const nextToggled = new Set(toggled);
  for (const row of rows) {
    // a row whose own step is one of the folded nodes: its parent is opened in full
    if (row.more !== undefined || row.fewer === true || !folded.has(row.id.slice(row.id.lastIndexOf('/') + 1)))
      continue;
    nextOpen.add(row.parent);
    // the parent and every row above it must be open: the biggest root starts open, every other row starts closed
    const parts = row.parent.split('/').slice(1);
    parts.forEach((_, at) => {
      // a level above can fold too (a pack of more than 8 ferrets folds its ferrets): its parent is opened in full
      nextOpen.add(at === 0 ? '' : `/${parts.slice(0, at).join('/')}`);
      const id = `/${parts.slice(0, at + 1).join('/')}`;
      if (id === biggest) nextToggled.delete(id);
      else nextToggled.add(id);
    });
  }
  return { open: nextOpen, toggled: nextToggled };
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
  /** The distance between two columns along the flow. */
  readonly step: number;
  /** Pixels a millisecond is thick: a part of a flow is drawn with it. */
  readonly scale: number;
}

/** The thinnest a node is drawn and the gap between two: a node never vanishes, however little time it holds. */
export const NODE_MIN_PX = 6;
export const NODE_GAP_PX = 22;
/** Kept free under the last node of a column, so its label has the room the others have. */
const LABEL_TAIL_PX = 22;
/** What a node's own width is along the flow. */
export const NODE_BAR_PX = 10;

/**
 * Places the graph in a box: columns along the flow (`flow` pixels, the last `tail` of them kept free for the last column's labels),
 * nodes stacked across it (`across` pixels). The same numbers run left to right on a desktop and top to bottom on a phone; the
 * caller turns them into x and y.
 */
export function layoutSankey(
  graph: SankeyGraph,
  flow: number,
  across: number,
  tail = 0,
  gap: number = NODE_GAP_PX,
): SankeyLayout {
  const placed: PlacedNode[] = [];
  const byId = new Map<string, PlacedNode>();
  const step = graph.columns.length > 1 ? Math.max(0, flow - tail - NODE_BAR_PX) / (graph.columns.length - 1) : 0;
  // one scale for the whole picture, so a flow is as thick where it leaves as where it arrives: the most crowded column decides
  let scale = Number.POSITIVE_INFINITY;
  for (const column of graph.columns) {
    if (column.length === 0) continue;
    const gaps = (column.length - 1) * gap;
    const sum = column.reduce((total, node) => total + Math.max(node.ms, 1), 0);
    // what every node is given as a least is paid first, so the column never grows past its box
    scale = Math.min(scale, Math.max(0, across - gaps - column.length * NODE_MIN_PX - LABEL_TAIL_PX) / sum);
  }
  if (!Number.isFinite(scale)) scale = 0;
  graph.columns.forEach((column, index) => {
    const thicknesses = column.map(node => Math.max(NODE_MIN_PX, node.ms * scale));
    const used = thicknesses.reduce((sum, thickness) => sum + thickness, 0) + Math.max(0, column.length - 1) * gap;
    let at = Math.max(0, (across - used) / 2);
    column.forEach((node, at2) => {
      const thickness = thicknesses[at2] as number;
      const home: PlacedNode = { node, a: index * step, b: at, length: NODE_BAR_PX, thickness };
      placed.push(home);
      byId.set(node.id, home);
      at += thickness + gap;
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
  return { nodes: placed, links, byId, step, scale };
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
  // a flow that skips a column runs on through its invisible place: this half ends where the next begins, so it is one band
  const a1 = to.node.through === true ? to.a + NODE_BAR_PX : to.a;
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

/**
 * How far across the picture is wanted so that the biggest node is `biggest` pixels thick, within `lo` and `hi`: the width of a band
 * is the message, so the picture grows (up to `hi`) before a band shrinks. Few nodes stay short.
 */
export function wantedAcross(
  graph: SankeyGraph,
  { lo, hi, biggest, gap }: { lo: number; hi: number; biggest: number; gap: number },
): number {
  const nodes = graph.columns.flat();
  const top = Math.max(1, ...nodes.map(node => node.ms));
  const want = biggest / top;
  let needed = 0;
  for (const column of graph.columns) {
    if (column.length === 0) continue;
    const sum = column.reduce((total, node) => total + Math.max(node.ms, 1), 0);
    needed = Math.max(needed, sum * want + (column.length - 1) * gap + column.length * NODE_MIN_PX + LABEL_TAIL_PX);
  }
  return Math.min(hi, Math.max(lo, Math.ceil(needed)));
}

/**
 * Where the labels of one column go, so that they never touch: each wants to sit at its node's middle, and gives way to the one
 * above it (pushed down) and, at the end, to the edge (pushed up). Labels move apart; the nodes stay where their time puts them.
 * `mids` and `heights` are in the order of the column, top to bottom; the answer is each label's top.
 */
export function spreadLabels(mids: readonly number[], heights: readonly number[], limit: number, pad = 2): number[] {
  const tops: number[] = [];
  mids.forEach((mid, index) => {
    const wanted = Math.max(0, mid - (heights[index] as number) / 2);
    const above = index === 0 ? 0 : (tops[index - 1] as number) + (heights[index - 1] as number) + pad;
    tops.push(Math.max(wanted, above));
  });
  for (let index = tops.length - 1; index >= 0; index -= 1) {
    const room = index === tops.length - 1 ? limit : (tops[index + 1] as number) - pad;
    tops[index] = Math.max(0, Math.min(tops[index] as number, room - (heights[index] as number)));
  }
  return tops;
}

/** The short word a kind goes by over a phone's diagram: the same words as the flame chart's `SHORT_WORD` (flame-chart.tsx, not exported). */
export const SHORT_KIND_WORD: Readonly<Record<TimeKind, string>> = {
  model: 'Model',
  build: 'Build',
  ci: 'CI',
  sleep: 'Sleep',
  command: 'Cmd',
  ferret: 'Ferret',
  you: 'You',
  idle: 'Idle',
  none: 'None',
};

/** The short word of a node of the "Kind of work" column, or nothing for any other node. */
export const shortKindWord = (node: Pick<SankeyNode, 'name' | 'kind'>): string | undefined =>
  node.kind !== undefined && node.name === KIND_WORD[node.kind] ? SHORT_KIND_WORD[node.kind] : undefined;

/** The line over a phone's diagram that says the levels, since their words are not on the flows: "Top to bottom: …". */
export const levelsLine = (graph: Pick<SankeyGraph, 'words'>): string =>
  `Top to bottom: ${graph.words.map(word => word.toLowerCase()).join(', ')}.`;

/** The tone of a node: its kind's colour, a neutral for a ferret or a "more". */
export const nodeTone = (node: SankeyNode): string =>
  node.kind === undefined ? 'var(--fg-soft)' : KIND_TONE[node.kind];

// ---------------------------------------------------------------------------------------------------------------- words on the picture

/** What a letter takes on the picture, on average (a little generous, so a label is cut early rather than run into the next one). */
export const GLYPH_PX = 6.4;
/** The height of one line of a label. */
export const LINE_PX = 14;
/** Fewest letters a cut name may keep (two and an ellipsis); under that there is no label at all. */
const MIN_CHARS = 3;

export interface Label {
  readonly name: string;
  /** "3 h 33 min · 45%": set only when there is room for a second line. */
  readonly figures?: string;
}

/** "3 h 33 min · 45%": the time of a node and its share of all the time drawn. */
export const figuresOf = (graph: Pick<SankeyGraph, 'total'>, node: Pick<SankeyNode, 'ms' | 'floor'>): string =>
  `${atLeast(node)}${duration(node.ms)} · ${String(percentOf(node.ms, graph.total))}%`;

/**
 * What a node says on the picture, in `width` x `height` pixels: its name and, under it, its figures. Room for one line only: the
 * name. A name that does not fit is cut with an ellipsis before it reaches the next label; no room for even that: no label (hover,
 * focus and the list have it).
 */
export function fitLabel(
  name: string,
  figures: string,
  width: number,
  height: number,
  mayCut = true,
): Label | undefined {
  const chars = Math.floor(width / GLYPH_PX);
  if (chars < MIN_CHARS || height < LINE_PX) return undefined;
  // a name that does not fit is cut only where that is allowed; elsewhere it is not drawn at all (a tap says it)
  if (name.length > chars && !mayCut) return undefined;
  const cut = name.length <= chars ? name : `${name.slice(0, chars - 1)}…`;
  return height >= 2 * LINE_PX && figures.length <= chars ? { name: cut, figures } : { name: cut };
}

// ---------------------------------------------------------------------------------------------------------------- following a path

/** What is picked: a node, or a flow (by its key). */
export type Picked = { readonly node: string } | { readonly link: string };

export const linkKey = (link: Pick<SankeyLink, 'from' | 'to'>): string => `${link.from}>${link.to}`;

/**
 * What a picked node or flow lights: ONLY the picked share. Every cell of the sum knows its ferret and its way, so the cells that pass
 * through the pick are added up, node by node and flow by flow, instead of following whole bands. Time that ends early is lit up to
 * where it ends, so what is lit in a column never adds up to more than the picked time.
 */
export interface Trace {
  /** The time lit in each node that has any. */
  readonly nodes: ReadonlyMap<string, number>;
  /** The time lit in each flow that has any. */
  readonly links: ReadonlyMap<string, number>;
  /** All the time that passes through the pick. */
  readonly ms: number;
}

export function traceOf(graph: SankeyGraph, pick: Picked): Trace {
  const nodes = new Map<string, number>();
  const links = new Map<string, number>();
  let ms = 0;
  for (const cell of graph.cells) {
    const pairs = cell.path.slice(1).map((to, at) => `${cell.path[at] as string}>${to}`);
    const through = 'node' in pick ? cell.path.includes(pick.node) : pairs.includes(pick.link);
    if (!through) continue;
    ms += cell.ms;
    for (const id of cell.path) nodes.set(id, (nodes.get(id) ?? 0) + cell.ms);
    for (const key of pairs) links.set(key, (links.get(key) ?? 0) + cell.ms);
  }
  return { nodes, links, ms };
}

type Item = { readonly name: string; readonly ms: number; readonly floor?: true | undefined };

/** "milo 40 min, tess 9 min": the first three and, when there are more, how many and how long they took together. */
const listOf = (items: readonly Item[]): string => {
  const shown = items.slice(0, 3).map(item => `${item.name} ${atLeast(item)}${duration(item.ms)}`);
  const rest = items.slice(3);
  const floor = rest.some(item => item.floor === true) ? 'at least ' : '';
  return rest.length > 0
    ? `${shown.join(', ')}, ${String(rest.length)} more ${floor}${duration(rest.reduce((sum, item) => sum + item.ms, 0))}`
    : shown.join(', ');
};

const COLUMN_NOUNS = ['ferrets', 'kinds', 'types', 'programs or tools'] as const;

/** A "N more" node in words: "45 more programs, 1 h 9 min: jq 4 min, sed 3 min, awk 2 min and 42 others." */
const moreSentence = (node: SankeyNode): string => {
  const members = node.members ?? [];
  const shown = members.slice(0, 3).map(item => `${item.name} ${atLeast(item)}${duration(item.ms)}`);
  const rest = members.length - shown.length;
  const named = rest > 0 ? `${shown.join(', ')} and ${String(rest)} others` : shown.join(', ');
  return `${String(node.more)} more ${COLUMN_NOUNS[node.column]}, ${atLeast(node)}${duration(node.ms)}${members.length === 0 ? '' : `: ${named}`}.`;
};

/** The node a flow really goes to: an invisible place is passed, and the program after it is meant. */
const onwardOf = (graph: SankeyGraph, id: string): string[] => {
  const nodes = new Map(graph.columns.flat().map(each => [each.id, each]));
  return graph.links
    .filter(link => link.from === id)
    .flatMap(link => (nodes.get(link.to)?.through === true ? onwardOf(graph, link.to) : [link.to]));
};

/**
 * One node in words: "milo: 4 h 42 min, 49%. Waiting for CI 1 h 32 min, Model thinking 1 h 6 min, Builds and tests 55 min, 4 more
 * 1 h 9 min. Most used program: gh." Its name, time and share, who spent it (over a pack), where it went on to, the program that ran
 * most, and what ends here.
 */
export function nodeSentence(graph: SankeyGraph, node: SankeyNode): string {
  if (node.more !== undefined) return moreSentence(node);
  const parts = [`${node.name}: ${atLeast(node)}${duration(node.ms)}, ${String(percentOf(node.ms, graph.total))}%.`];
  // a ferret's share of a floor is a floor too: the names beyond the largest were poured into "Other names"
  if (node.byFerret !== undefined && node.column > 0)
    parts.push(
      node.byFerret.length === 1 && node.floor !== true
        ? `Only ${(node.byFerret[0] as { name: string }).name}.`
        : `${listOf(node.byFerret.map(each => ({ ...each, ...(node.floor === true ? { floor: true as const } : {}) })))}.`,
    );
  const nodes = new Map(graph.columns.flat().map(each => [each.id, each]));
  const onward = graph.links
    .filter(link => link.from === node.id)
    .map(link => {
      const through = nodes.get(link.to)?.through === true;
      // every flow of the graph ends at a node of the graph
      const to = nodes.get(through ? (onwardOf(graph, link.to)[0] as string) : link.to) as SankeyNode;
      return {
        name: to.more === undefined ? to.name : `${String(to.more)} more ${COLUMN_NOUNS[to.column]}`,
        ms: link.ms,
        ...(to.floor === true ? { floor: true as const } : {}),
      };
    })
    .sort((a, b) => b.ms - a.ms || a.name.localeCompare(b.name));
  // a ferret and a kind say where their time went; a type and a program say the program that ran (below)
  if (node.column < 2 && onward.length > 0) parts.push(`${listOf(onward)}.`);
  if (node.column < 3) {
    // the program that ran most under it, from the cells that pass through it, folded ones too; a tool (Edit, Read) and "Other names" are no program
    const programs = new Map<string, number>();
    let others = 0;
    // a picked type: names poured into "Other names" never pass through the type's node, so all of its KIND's "Other names" may hold it
    const ofKind = node.column === 2 && node.kind !== undefined ? node.kind : undefined;
    for (const cell of graph.cells) {
      if (cell.other === true && (cell.path.includes(node.id) || (ofKind !== undefined && cell.kind === ofKind)))
        others += cell.ms;
      if (!cell.path.includes(node.id) || cell.program === undefined) continue;
      programs.set(cell.program, (programs.get(cell.program) ?? 0) + cell.ms);
    }
    const ranked = [...programs].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const top = ranked[0];
    // "Other names" pours many names together, and what is hidden there can belong to any program: the lead must be at least all of it
    if (top !== undefined && top[1] - (ranked[1]?.[1] ?? 0) >= others)
      parts.push(
        programs.size === 1 && top[1] >= node.ms && others === 0
          ? `All of it ran ${top[0]}.`
          : `Most used program: ${top[0]}.`,
      );
  }
  if (node.column < 3 && node.out < node.ms) parts.push(`${duration(node.ms - node.out)} ends here.`);
  return parts.join(' ');
}

/** The node a flow really comes from: an invisible place is passed back, to the kind the flow began at; none when several kinds come in. */
const originOf = (graph: SankeyGraph, id: string): string | undefined => {
  const nodes = new Map(graph.columns.flat().map(each => [each.id, each]));
  let at = id;
  while (nodes.get(at)?.through === true) {
    const into = graph.links.filter(link => link.to === at);
    if (into.length !== 1) return undefined;
    at = (into[0] as SankeyLink).from;
  }
  return at;
};

/** What a node is called in a sentence: a "N more" node says what it holds. */
const spoken = (node: SankeyNode | undefined): string =>
  node === undefined
    ? ''
    : node.more === undefined
      ? node.name
      : `${String(node.more)} more ${COLUMN_NOUNS[node.column]}`;

/** One flow in words. A flow that skips a column has its name on its whole length; into a floor it says "at least". */
export function linkSentence(graph: SankeyGraph, link: SankeyLink): string {
  const nodes = new Map(graph.columns.flat().map(each => [each.id, each]));
  const to = nodes.get(link.to)?.through === true ? (onwardOf(graph, link.to)[0] as string) : link.to;
  const from = originOf(graph, link.from);
  // a flow that gathers several kinds is named after none of them
  const said = from === undefined ? spoken(nodes.get(to)) : `${spoken(nodes.get(from))} to ${spoken(nodes.get(to))}`;
  return `${said}: ${atLeast(nodes.get(to) ?? {})}${duration(link.ms)}, ${String(percentOf(link.ms, graph.total))}%.`;
}

/** What is picked, in words; nothing when it is not in the picture any more. */
export function pickSentence(graph: SankeyGraph, pick: Picked): string | undefined {
  if ('node' in pick) {
    const node = graph.columns.flat().find(each => each.id === pick.node);
    return node === undefined ? undefined : nodeSentence(graph, node);
  }
  const link = graph.links.find(each => linkKey(each) === pick.link);
  return link === undefined ? undefined : linkSentence(graph, link);
}

/** How strongly a node is drawn, so neighbours in a column differ in every theme: four wide steps, by place among its neighbours. */
export const SHADES = [92, 56, 76, 40] as const;
export const shadeOf = (index: number): number => SHADES[index % SHADES.length] as number;

/**
 * What the picture says it covers: the whole time (not the part zoomed to), or only what has been read so far when the read was cut
 * short, and, over a pack that shows only some of its ferrets, how many of how many.
 */
export const scopeWords = (readSoFar: boolean, shown?: number, total?: number): string => {
  const time = readSoFar ? 'Read so far, not the whole time.' : 'Covers the whole time, not the part you zoomed to.';
  return shown !== undefined && total !== undefined && shown < total
    ? `${time} Of the ${String(total)} ferrets, ${String(shown)} are shown.`
    : time;
};

/** "Left out: idle 43 h, nothing recorded 1 h." — or nothing to say. */
export const leftOutLine = (graph: Pick<SankeyGraph, 'leftOut'>): string | undefined =>
  graph.leftOut.length === 0
    ? undefined
    : `Left out: ${graph.leftOut.map(each => `${each.name} ${atLeast(each)}${duration(each.ms)}`).join(', ')}.`;

/**
 * The one line over the picture: the total, how many ferrets side by side (over a pack: their time adds up past the clock), and what
 * was left out. "9 h 37 min of work and waiting, 6 ferrets side by side. Left out: idle 52 h 44 min."
 */
export function introLine(graph: Pick<SankeyGraph, 'total' | 'ferrets' | 'leftOut' | 'idleCounted'>): string {
  const side = graph.ferrets > 1 ? `, ${String(graph.ferrets)} ferrets side by side` : '';
  const left = leftOutLine(graph);
  return `${duration(graph.total)} of ${graph.idleCounted ? 'time' : 'work and waiting'}${side}.${left === undefined ? '' : ` ${left}`}`;
}
