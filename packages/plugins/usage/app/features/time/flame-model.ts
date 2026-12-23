/**
 * THE FLAME CHART'S NUMBERS. Pure and total: a `TimeAnalysis` (or a pack's `breakdown`) becomes a tree of frames, the filters cut
 * stretches out of it, an axis maps time to pixels with a thin mark where something was left out, and a layout says which frame
 * is drawn where. The components only draw what this says, so every number and sentence on the chart is a table in a test.
 *
 * TWO TREES, ONE SHAPE.
 *  - IN ORDER: time runs left to right, from the spans of the whole read. Levels: turn > kind of work > the command or tool.
 *  - ADDED UP: the same kinds with equal stacks merged and widest first, from `breakdown` (the daemon's exact sum, kept before
 *    any folding, which a folded span cannot give). Levels: kind of work > what ran (a command word or a tool) > its short name.
 *    In a pack one level more on top: the ferret.
 *
 * NOTHING IS GUESSED. A stretch the filters leave out is CUT OUT of the axis and leaves a thin mark that says what and how
 * long; the rest gets the whole width. Thin neighbours are folded into one frame with a count, never dropped. A command left in
 * the background is a level of its own, never added to the totals again.
 *
 * Only fixed words, numbers and the masked short names Time already sends: no command line, path or message text.
 */
import type { TimeAnalysis, TimeBreakdownRow, TimeKind, TimePack, TimeSpan } from '../../../contract/index.ts';
import { formatDuration } from './format.ts';
import { type LeftOut, START_LEFT_OUT, withKindLeftOut } from './left-out.ts';
import { commandWord, KIND_TONE, KIND_WORD, spanLabel } from './time-model.ts';

export type FlameMode = 'order' | 'added';

/** The kinds in the order the filter lists them. */
export const FILTER_KINDS: readonly TimeKind[] = [
  'model',
  'build',
  'ci',
  'command',
  'sleep',
  'ferret',
  'you',
  'idle',
  'none',
];

/** What the person has ticked off: kinds of work and command words. Everything not here is shown. */
export interface Filters {
  /** The kinds left out: the very set "Where it went" and the headline read (left-out.ts). */
  readonly kinds: LeftOut;
  readonly commands: ReadonlySet<string>;
}

/** Idle and "nothing recorded" start left out: a ferret that sat idle for two days would otherwise be two days of one colour. */
export const startFilters = (): Filters => ({ kinds: START_LEFT_OUT, commands: new Set<string>() });

export interface Leavable {
  readonly kind: TimeKind;
  readonly command?: string | undefined;
}

export const isLeftOut = (left: Filters, item: Leavable): boolean =>
  left.kinds.has(item.kind) || (item.command !== undefined && left.commands.has(item.command));

/** Flip one kind: ticked on or off. */
export const withKind = (left: Filters, kind: TimeKind, shown: boolean): Filters => ({
  kinds: withKindLeftOut(left.kinds, kind, !shown),
  commands: left.commands,
});

export const withCommand = (left: Filters, command: string, shown: boolean): Filters => {
  const commands = new Set(left.commands);
  if (shown) commands.delete(command);
  else commands.add(command);
  return { kinds: left.kinds, commands };
};

type FrameRole = 'ferret' | 'turn' | 'kind' | 'what' | 'name' | 'other' | 'short';

export interface Frame {
  /** Stable while the ferret runs (it is made of what the frame is and where it starts), so a zoom and a focus survive a live read. */
  readonly id: string;
  readonly parent: string | undefined;
  readonly depth: number;
  readonly name: string;
  readonly role: FrameRole;
  readonly kind: TimeKind | undefined;
  /** Every stretch in it was waiting: drawn striped. */
  readonly waiting: boolean;
  /** Where it sits on the axis: real ms from the start in order, a running sum of ms in added up. */
  readonly from: number;
  readonly to: number;
  /** Time spent in it, left-out stretches not counted, and the time of its own that no child holds. */
  readonly ms: number;
  readonly self: number;
  /** How many stretches it holds. */
  readonly count: number;
  readonly failed: number;
  /** Where its record starts in the transcript, when it is one call. */
  readonly offset?: number;
  /** A folded span stands for several short stretches. */
  readonly folded?: number;
  /** A name whose kind has an "other" cell: what was poured into it is not counted here, so its time is a floor ("at least"). */
  readonly atLeast?: true;
  /** A zoom cut it: some of it is outside the window drawn, so its time here is the part in view, not all of it. */
  readonly clipped?: true;
  readonly children: readonly string[];
}

/** A stretch the filters left out, merged with the ones touching it. */
export interface Cut {
  readonly from: number;
  readonly to: number;
  /** Time cut out, by kind, largest first. */
  readonly by: readonly { readonly kind: TimeKind; readonly ms: number }[];
  readonly ms: number;
}

export interface FlameTree {
  readonly mode: FlameMode;
  readonly frames: readonly Frame[];
  readonly byId: ReadonlyMap<string, Frame>;
  readonly roots: readonly string[];
  /** Time in all the frames at the top: what shares are of. */
  readonly total: number;
  /** The extent of the axis. */
  readonly from: number;
  readonly to: number;
  readonly cuts: readonly Cut[];
  /** Time the filters left out, in all. */
  readonly leftOutMs: number;
  /** What each level is, top (or left) to bottom (or right): said once on the page. */
  readonly levels: readonly string[];
}

interface Draft {
  id: string;
  parent: string | undefined;
  depth: number;
  name: string;
  role: FrameRole;
  kind: TimeKind | undefined;
  waitingMs: number;
  from: number;
  to: number;
  ms: number;
  count: number;
  failed: number;
  offset?: number;
  folded?: number;
  atLeast?: true;
  clipped?: true;
  children: Draft[];
}

const draftOf = (
  id: string,
  parent: Draft | undefined,
  role: FrameRole,
  name: string,
  kind: TimeKind | undefined,
  from: number,
): Draft => ({
  id,
  parent: parent?.id,
  depth: parent === undefined ? 0 : parent.depth + 1,
  name,
  role,
  kind,
  waitingMs: 0,
  from,
  to: from,
  ms: 0,
  count: 0,
  failed: 0,
  children: [],
});

/** Puts `ms` of one stretch into a frame and every one above it. */
function charge(
  chain: readonly Draft[],
  stretch: { ms: number; waiting: boolean; failed: number; count: number; to: number; clipped?: boolean },
): void {
  for (const draft of chain) {
    if (stretch.clipped === true) draft.clipped = true;
    draft.ms += stretch.ms;
    if (stretch.waiting) draft.waitingMs += stretch.ms;
    draft.failed += stretch.failed;
    draft.count += stretch.count;
    draft.to = Math.max(draft.to, stretch.to);
  }
}

function seal(drafts: readonly Draft[]): Frame[] {
  const out: Frame[] = [];
  const visit = (draft: Draft): void => {
    const held = draft.children.reduce((sum, child) => sum + child.ms, 0);
    out.push({
      id: draft.id,
      parent: draft.parent,
      depth: draft.depth,
      name: draft.name,
      role: draft.role,
      kind: draft.kind,
      waiting: draft.ms > 0 && draft.waitingMs >= draft.ms,
      from: draft.from,
      to: draft.to,
      ms: draft.ms,
      self: Math.max(0, draft.ms - held),
      count: draft.count,
      failed: draft.failed,
      ...(draft.offset === undefined ? {} : { offset: draft.offset }),
      ...(draft.folded === undefined ? {} : { folded: draft.folded }),
      ...(draft.atLeast === true ? { atLeast: true as const } : {}),
      ...(draft.clipped === true ? { clipped: true as const } : {}),
      children: draft.children.map(child => child.id),
    });
    for (const child of draft.children) visit(child);
  };
  for (const draft of drafts) visit(draft);
  return out;
}

const treeOf = (
  mode: FlameMode,
  roots: readonly Draft[],
  cuts: readonly Cut[],
  extent: { from: number; to: number },
  leftOutMs: number,
  levels: readonly string[],
): FlameTree => {
  const frames = seal(roots);
  return {
    mode,
    frames,
    byId: new Map(frames.map(frame => [frame.id, frame])),
    roots: roots.map(root => root.id),
    total: roots.reduce((sum, root) => sum + root.ms, 0),
    from: extent.from,
    to: extent.to,
    cuts,
    leftOutMs,
    levels,
  };
};

/** The part of [from, to) inside the window, in ms. */
const inside = (from: number, to: number, window: { from: number; to: number }): number =>
  Math.max(0, Math.min(to, window.to) - Math.max(from, window.from));

/** The words on one frame of the "in order" tree for a span: Time's own words for a span, so both pictures say the same. */
const spanName = (span: TimeSpan): string => spanLabel(span);

/**
 * THE "IN ORDER" TREE of the part of the timeline in `window`: turn > kind of work > command or tool.
 *
 * Consecutive spans of one turn are one turn frame; a stretch between turns (no turn: a gap, named by what ended it) is its own
 * frame at the top. Under a turn, consecutive spans of one kind are one kind frame, and each call or request is a frame under it
 * (a request or a gap with no name of its own is the kind frame itself). Stretches the filters leave out are not frames: they
 * are merged into `cuts`, which the axis cuts out.
 */
export function buildInOrder(
  spans: readonly TimeSpan[],
  left: Filters,
  window: { readonly from: number; readonly to: number },
  /** The whole timeline, so a zoom is told from "all of it"; the window itself when it is not given. */
  whole?: { readonly from: number; readonly to: number },
): FlameTree {
  const roots: Draft[] = [];
  const cuts: { from: number; to: number; ms: number; kinds: Map<TimeKind, number> }[] = [];
  let leftOutMs = 0;
  let turn: Draft | undefined;
  let kind: Draft | undefined;
  let kindWaiting = false;
  let turnKey: number | undefined;
  let lastTo: number | undefined;
  const turnCount = new Map<number, number>();
  let extentFrom = window.to;
  let extentTo = window.from;
  for (const span of spans) {
    const ms = inside(span.from, span.to, window);
    if (ms <= 0) continue;
    const from = Math.max(span.from, window.from);
    const to = Math.min(span.to, window.to);
    // Ids are made of the span's TRUE start, not the part in view: a zoom changes the window, and a bar tapped in the whole picture must be
    // the same bar (the same id) in the finer one, or its focus and its readout are lost.
    const trueFrom = span.from;
    const clipped = span.from < window.from || span.to > window.to;
    extentFrom = Math.min(extentFrom, from);
    extentTo = Math.max(extentTo, to);
    if (isLeftOut(left, span)) {
      const last = cuts.at(-1);
      if (last !== undefined && last.to === from) {
        last.to = to;
        last.ms += ms;
        last.kinds.set(span.kind, (last.kinds.get(span.kind) ?? 0) + ms);
      } else cuts.push({ from, to, ms, kinds: new Map([[span.kind, ms]]) });
      leftOutMs += ms;
      lastTo = to;
      continue;
    }
    const key = span.turn !== undefined && span.turn > 0 ? span.turn : undefined;
    const turnsSeen = turnCount.get(key ?? -1) ?? 0;
    const named =
      span.tool !== undefined || span.target !== undefined || span.command !== undefined || span.folded !== undefined;
    const broke = lastTo !== undefined && lastTo !== from;
    if (turn === undefined || key === undefined || key !== turnKey || broke) {
      turnKey = key;
      kind = undefined;
      if (key !== undefined) turnCount.set(key, turnsSeen + 1);
      turn =
        key === undefined
          ? draftOf(
              `g:${String(trueFrom)}`,
              undefined,
              'kind',
              named ? spanName(span) : KIND_WORD[span.kind],
              span.kind,
              from,
            )
          : draftOf(
              turnsSeen === 0 ? `t:${String(key)}` : `t:${String(key)}:${String(turnsSeen)}`,
              undefined,
              'turn',
              `Turn ${String(key)}`,
              undefined,
              from,
            );
      roots.push(turn);
    }
    const stretch = {
      ms,
      waiting: span.waiting,
      failed: span.failed === true ? (span.failures ?? 1) : 0,
      count: span.folded ?? 1,
      to,
      clipped,
    };
    lastTo = to;
    if (turn.role === 'kind') {
      // A stretch between turns is the whole frame; it never holds another.
      if (span.offset !== undefined) turn.offset = span.offset;
      if (span.folded !== undefined) turn.folded = span.folded;
      charge([turn], stretch);
      continue;
    }
    const sameRun = kind !== undefined && kind.kind === span.kind && kindWaiting === span.waiting;
    if (!sameRun) {
      kindWaiting = span.waiting;
      kind = draftOf(
        `${turn.id}/k:${span.kind}:${String(trueFrom)}:${span.waiting ? 'w' : 'x'}`,
        turn,
        'kind',
        KIND_WORD[span.kind],
        span.kind,
        from,
      );
      turn.children.push(kind);
    }
    const run = kind as Draft;
    if (named) {
      // a call that is named as its kind is ("Waiting for CI" under Waiting for CI) says what it ran instead (`gh`)
      const said = spanName(span);
      const leafName =
        said.toLowerCase() === KIND_WORD[span.kind].toLowerCase() && span.target !== undefined ? span.target : said;
      // the id holds the turn and the call's own start, not the run: the run starts at the first span IN VIEW and changes with every zoom
      const leaf = draftOf(`${turn.id}/s:${String(trueFrom)}`, run, 'name', leafName, span.kind, from);
      if (span.offset !== undefined) leaf.offset = span.offset;
      if (span.folded !== undefined) leaf.folded = span.folded;
      run.children.push(leaf);
      charge([turn, run, leaf], stretch);
    } else charge([turn, run], stretch);
  }
  const merged: Cut[] = cuts.map(cut => ({
    from: cut.from,
    to: cut.to,
    ms: cut.ms,
    by: [...cut.kinds.entries()].map(([k, ms]) => ({ kind: k, ms })).sort((a, b) => b.ms - a.ms),
  }));
  return treeOf('order', roots, merged, whole ?? { from: Math.min(extentFrom, extentTo), to: extentTo }, leftOutMs, [
    'Turn',
    'Kind of work',
    'Command',
  ]);
}

const SHELL_TOOL = /^(bash|shell|exec_command|local_shell|exec)$/i;

/**
 * The short name under what ran (a program such as `bun`), or none: a file name under Edit or Read stops at the tool, and a name that
 * says what its parent already says (`sleep` under Sleep) is drawn once.
 */
export function programOf(row: TimeBreakdownRow, whatName: string): string | undefined {
  if (row.target === undefined || row.other === true) return undefined;
  if (row.command === undefined && row.tool !== undefined && !SHELL_TOOL.test(row.tool)) return undefined;
  const same = (word: string): boolean => word.toLowerCase() === (row.target as string).toLowerCase();
  if (same(whatName) || (row.command !== undefined && same(row.command))) return undefined;
  return row.target;
}

/** What ran, as the second level of "added up": a command word when the reader found one, else the tool. */
function whatOf(row: TimeBreakdownRow): { key: string; name: string } {
  if (row.other === true) return { key: 'other', name: 'Other names' };
  if (row.command !== undefined) return { key: `c:${row.command}`, name: commandWord(row.command) };
  if (row.tool !== undefined)
    return SHELL_TOOL.test(row.tool) ? { key: 'shell', name: 'Commands' } : { key: `t:${row.tool}`, name: row.tool };
  return { key: 'none', name: '' };
}

/**
 * Builds the kind > what > name levels of the cells in `rows` under `top` (a ferret frame in a pack, nothing otherwise),
 * widest first. `offset` is where the first frame starts on the axis.
 */
function addedLevels(
  rows: readonly TimeBreakdownRow[],
  left: Filters,
  parent: Draft | undefined,
  idPrefix: string,
  offset: number,
): Draft[] {
  const kept = rows.filter(row => !isLeftOut(left, row));
  // a kind with an "other" cell holds names the daemon poured away: every name of it is "at least" what it shows
  const floor = kindsWithOther(rows);
  const byKind = new Map<TimeKind, TimeBreakdownRow[]>();
  for (const row of kept) byKind.set(row.kind, [...(byKind.get(row.kind) ?? []), row]);
  const kinds = [...byKind.entries()]
    .map(([kind, list]) => ({ kind, list, ms: list.reduce((sum, row) => sum + row.ms, 0) }))
    .sort((a, b) => b.ms - a.ms || a.kind.localeCompare(b.kind));
  const out: Draft[] = [];
  let at = offset;
  for (const { kind, list, ms } of kinds) {
    const top = draftOf(`${idPrefix}k:${kind}`, parent, 'kind', KIND_WORD[kind], kind, at);
    top.ms = ms;
    top.waitingMs = list.filter(row => row.waiting).reduce((sum, row) => sum + row.ms, 0);
    top.count = list.reduce((sum, row) => sum + row.count, 0);
    top.to = at + ms;
    const whats = new Map<string, { name: string; rows: TimeBreakdownRow[] }>();
    for (const row of list) {
      const what = whatOf(row);
      if (what.name === '') continue;
      const held = whats.get(what.key) ?? { name: what.name, rows: [] };
      held.rows.push(row);
      whats.set(what.key, held);
    }
    let whatAt = at;
    const second = [...whats.entries()]
      .map(([key, held]) => ({ key, ...held, ms: held.rows.reduce((sum, row) => sum + row.ms, 0) }))
      .sort((a, b) => b.ms - a.ms || a.key.localeCompare(b.key));
    for (const what of second) {
      const middle = draftOf(
        `${top.id}/w:${what.key}`,
        top,
        what.key === 'other' ? 'other' : 'what',
        what.name,
        kind,
        whatAt,
      );
      if (what.key !== 'other' && floor.has(kind)) middle.atLeast = true;
      middle.ms = what.ms;
      middle.waitingMs = what.rows.filter(row => row.waiting).reduce((sum, row) => sum + row.ms, 0);
      middle.count = what.rows.reduce((sum, row) => sum + row.count, 0);
      middle.to = whatAt + what.ms;
      // what ran says what its kind already says ("Waiting for CI" under Waiting for CI): drawn once, its names go straight under the kind
      const once = what.key !== 'other' && what.name.toLowerCase() === KIND_WORD[kind].toLowerCase();
      const holder = once ? top : middle;
      let nameAt = whatAt;
      const merged = new Map<string, { ms: number; waiting: number; count: number }>();
      for (const row of what.rows) {
        const program = programOf(row, what.name);
        if (program === undefined) continue;
        const held = merged.get(program) ?? { ms: 0, waiting: 0, count: 0 };
        held.ms += row.ms;
        held.count += row.count;
        if (row.waiting) held.waiting += row.ms;
        merged.set(program, held);
      }
      for (const [target, held] of [...merged.entries()].sort(
        (a, b) => b[1].ms - a[1].ms || a[0].localeCompare(b[0]),
      )) {
        const leaf = draftOf(`${middle.id}/n:${target}`, holder, 'name', target, kind, nameAt);
        if (floor.has(kind)) leaf.atLeast = true;
        leaf.ms = held.ms;
        leaf.waitingMs = held.waiting;
        leaf.count = held.count;
        leaf.to = nameAt + held.ms;
        holder.children.push(leaf);
        nameAt += held.ms;
      }
      if (!once) top.children.push(middle);
      whatAt += what.ms;
    }
    out.push(top);
    at += ms;
  }
  // a frame's `to` of the last kind row has to be the end of its own share (set above); nothing else is carried.
  return out;
}

/** The kinds that have an "other" cell in these rows: the names of those kinds are a floor, not exact. */
export const kindsWithOther = (rows: readonly TimeBreakdownRow[]): ReadonlySet<TimeKind> =>
  new Set(rows.filter(row => row.other === true).map(row => row.kind));

/** THE "ADDED UP" TREE of one ferret: the exact sum, equal stacks merged, widest first. */
export function buildAddedUp(rows: readonly TimeBreakdownRow[], left: Filters): FlameTree {
  const roots = addedLevels(rows, left, undefined, '', 0);
  const total = roots.reduce((sum, root) => sum + root.ms, 0);
  const leftOutMs = rows.filter(row => isLeftOut(left, row)).reduce((sum, row) => sum + row.ms, 0);
  return treeOf('added', roots, [], { from: 0, to: total }, leftOutMs, ['Kind of work', 'Command', 'Program']);
}

/** THE "ADDED UP" TREE of a pack: one level more on top, the ferret, then the same levels under each. */
export function buildPackAddedUp(lanes: TimePack['lanes'], left: Filters): FlameTree {
  const tops = lanes
    .filter(lane => lane.breakdown !== undefined)
    .map(lane => ({
      lane,
      rows: lane.breakdown as readonly TimeBreakdownRow[],
      ms: (lane.breakdown ?? []).filter(row => !isLeftOut(left, row)).reduce((sum, row) => sum + row.ms, 0),
    }))
    .filter(top => top.ms > 0)
    .sort((a, b) => b.ms - a.ms || a.lane.name.localeCompare(b.lane.name));
  const roots: Draft[] = [];
  let at = 0;
  for (const { lane, rows, ms } of tops) {
    const ferret = draftOf(`f:${lane.ferret}`, undefined, 'ferret', lane.name, undefined, at);
    ferret.ms = ms;
    ferret.to = at + ms;
    const kinds = addedLevels(rows, left, ferret, `${ferret.id}/`, at);
    ferret.children = kinds;
    ferret.waitingMs = kinds.reduce((sum, kind) => sum + kind.waitingMs, 0);
    ferret.count = kinds.reduce((sum, kind) => sum + kind.count, 0);
    roots.push(ferret);
    at += ms;
  }
  const leftOutMs = lanes
    .flatMap(lane => lane.breakdown ?? [])
    .filter(row => isLeftOut(left, row))
    .reduce((sum, row) => sum + row.ms, 0);
  return treeOf('added', roots, [], { from: 0, to: at }, leftOutMs, ['Ferret', 'Kind of work', 'Command', 'Program']);
}

/** The command words that appear in a set of cells or spans, in the order a person reads them, for the filter's second row. */
export function commandsPresent(items: readonly { readonly command?: string | undefined }[]): readonly string[] {
  const seen = new Set<string>();
  for (const item of items) if (item.command !== undefined) seen.add(item.command);
  return [...seen].sort((a, b) => commandWord(a).localeCompare(commandWord(b)));
}

// ---------------------------------------------------------------------------------------------------------------- the axis

/** What a cut mark is wide on the screen, and the thinnest cut that gets a mark at all (a share of the time kept). */
export const CUT_PX = 4;
/** A cut gets a mark only when it is at least this share of the time kept, and only the largest few do: sixty small idle gaps would otherwise be sixty marks. */
const CUT_MIN_SHARE = 1 / 100;
export const MAX_MARKS = 12;

interface Mark {
  /** Where it starts on the axis, in pixels, and what it left out. */
  readonly at: number;
  readonly cut: Cut;
}

export interface Axis {
  /** The length of the whole axis in pixels. */
  readonly length: number;
  /** A time (or an added-up position) to a pixel; inside a cut it is the cut's start. */
  readonly x: (t: number) => number;
  /** A pixel back to a time. */
  readonly t: (x: number) => number;
  readonly marks: readonly Mark[];
  /** Cuts too thin to have a mark, and the time in them: said in the line under the chart, not hidden. */
  readonly unmarked: { readonly count: number; readonly ms: number };
}

/**
 * The axis of the view [lo, hi]: the time kept runs across `length` pixels, and each cut that is wide enough takes a thin mark
 * in place of its time. Monotonic: a later time is never to the left of an earlier one.
 */
export function makeAxis(lo: number, hiAsked: number, cuts: readonly Cut[], length: number): Axis {
  const hi = Math.max(hiAsked, lo + 1);
  const span = Math.max(1, hi - lo);
  const clipped = cuts
    .map(cut => ({ cut, from: Math.max(cut.from, lo), to: Math.min(cut.to, hi) }))
    .filter(entry => entry.to > entry.from);
  const cutMs = clipped.reduce((sum, entry) => sum + (entry.to - entry.from), 0);
  const keptMs = Math.max(1, span - cutMs);
  const marked = clipped
    .filter(entry => entry.to - entry.from >= keptMs * CUT_MIN_SHARE)
    .sort((a, b) => b.to - b.from - (a.to - a.from) || a.from - b.from)
    .slice(0, MAX_MARKS);
  const markedSet = new Set(marked);
  const unmarkedList = clipped.filter(entry => !markedSet.has(entry));
  const room = Math.max(1, length - marked.length * CUT_PX);
  // Time spent in a marked cut takes CUT_PX; an unmarked cut takes nothing (its time is not drawn, not counted in the kept scale).
  const drawn = Math.max(
    1,
    span -
      unmarkedList.reduce((sum, entry) => sum + (entry.to - entry.from), 0) -
      marked.reduce((sum, entry) => sum + (entry.to - entry.from), 0),
  );
  const scale = room / drawn;
  const pieces: {
    readonly t0: number;
    readonly t1: number;
    readonly x0: number;
    readonly x1: number;
    readonly cut: boolean;
  }[] = [];
  const stops = [...clipped].sort((a, b) => a.from - b.from);
  let t = lo;
  let x = 0;
  const marks: Mark[] = [];
  for (const entry of stops) {
    if (entry.from > t) {
      pieces.push({ t0: t, t1: entry.from, x0: x, x1: x + (entry.from - t) * scale, cut: false });
      x += (entry.from - t) * scale;
    }
    if (markedSet.has(entry)) {
      pieces.push({ t0: entry.from, t1: entry.to, x0: x, x1: x + CUT_PX, cut: true });
      marks.push({ at: x, cut: entry.cut });
      x += CUT_PX;
    } else pieces.push({ t0: entry.from, t1: entry.to, x0: x, x1: x, cut: true });
    t = Math.max(t, entry.to);
  }
  if (hi > t) pieces.push({ t0: t, t1: hi, x0: x, x1: x + (hi - t) * scale, cut: false });
  const total = pieces.length === 0 ? 0 : (pieces.at(-1)?.x1 ?? 0);
  return {
    length: total,
    x: time => {
      if (time <= lo) return 0;
      if (time >= hi) return total;
      for (const piece of pieces) {
        if (time > piece.t1) continue;
        // the end of a cut is the far side of its mark, the inside of it is its start
        if (piece.cut) return time >= piece.t1 ? piece.x1 : piece.x0;
        return piece.x0 + (time - piece.t0) * scale;
      }
      return total;
    },
    t: px => {
      if (px <= 0) return lo;
      for (const piece of pieces) {
        if (px > piece.x1) continue;
        if (piece.cut || piece.x1 === piece.x0) return piece.t0;
        return piece.t0 + (px - piece.x0) / scale;
      }
      return hi;
    },
    marks,
    unmarked: { count: unmarkedList.length, ms: unmarkedList.reduce((sum, entry) => sum + (entry.to - entry.from), 0) },
  };
}

/** The sentence for one cut mark: "43 h idle, left out". The biggest kind names it; others are counted in. */
export function cutWords(cut: Cut): string {
  const [first, ...rest] = cut.by;
  if (first === undefined) return `${formatDuration(cut.ms)} left out`;
  const name = KIND_LOWER[first.kind];
  return rest.length === 0
    ? `${formatDuration(cut.ms)} ${name}, left out`
    : `${formatDuration(cut.ms)} left out (mostly ${name}, and ${String(rest.length)} more ${rest.length === 1 ? 'kind' : 'kinds'})`;
}

const KIND_LOWER: Readonly<Record<TimeKind, string>> = {
  model: 'thinking',
  build: 'builds and tests',
  ci: 'waiting for CI',
  sleep: 'in a sleep',
  command: 'other commands',
  ferret: 'waiting for a ferret',
  you: 'waiting for you',
  idle: 'idle',
  none: 'nothing recorded',
};

// ---------------------------------------------------------------------------------------------------------------- the layout

/** The narrowest a frame is drawn on its own; thinner neighbours are folded into one. */
export const MIN_FRAME_PX = 3;

export interface Rect {
  /** The frame, or for a folded rect the first of the frames it stands for. */
  readonly id: string;
  /** Along the axis, in pixels. */
  readonly a0: number;
  readonly a1: number;
  readonly depth: number;
  /** Set when this rect stands for several thin neighbours. */
  readonly folded?: {
    readonly ids: readonly string[];
    readonly ms: number;
    readonly from: number;
    readonly to: number;
    /** The kind with most time among the pieces: the folded piece takes its colour, never a grey. */
    readonly kind: TimeKind | undefined;
  };
}

/** The kind with most time in some frames (a turn has none of its own: its kinds under it count). */
function longestKind(tree: FlameTree, frames: readonly Frame[]): TimeKind | undefined {
  const sums = new Map<TimeKind, number>();
  const add = (frame: Frame): void => {
    if (frame.kind !== undefined) {
      sums.set(frame.kind, (sums.get(frame.kind) ?? 0) + frame.ms);
      return;
    }
    for (const id of frame.children) {
      const child = tree.byId.get(id);
      if (child !== undefined) add(child);
    }
  };
  for (const frame of frames) add(frame);
  let best: TimeKind | undefined;
  let most = -1;
  for (const [kind, ms] of [...sums].sort((a, b) => a[0].localeCompare(b[0]))) {
    if (ms > most) {
      best = kind;
      most = ms;
    }
  }
  return best;
}

/** The frames that touch the view [lo, hi], drawn from the frame whose range holds it (its ancestors are full-width). */
export function layoutFrames(
  tree: FlameTree,
  view: { readonly lo: number; readonly hi: number },
  axis: Axis,
  /** The thinnest a bar is drawn on its own: a thumb on a phone needs more than a mouse does. */
  minPx: number = MIN_FRAME_PX,
): Rect[] {
  const rects: Rect[] = [];
  const touching = (frame: Frame): boolean => frame.to > view.lo && frame.from < view.hi;
  const walk = (ids: readonly string[]): void => {
    let run: Frame[] = [];
    const flush = (): void => {
      if (run.length === 0) return;
      const first = run[0] as Frame;
      const last = run.at(-1) as Frame;
      const a0 = axis.x(Math.max(first.from, view.lo));
      const a1 = axis.x(Math.min(last.to, view.hi));
      const width = Math.max(1, a1 - a0);
      if (run.length === 1) rects.push({ id: first.id, a0, a1: a0 + width, depth: first.depth });
      else
        rects.push({
          id: first.id,
          a0,
          a1: a0 + width,
          depth: first.depth,
          folded: {
            ids: run.map(frame => frame.id),
            ms: run.reduce((sum, frame) => sum + frame.ms, 0),
            from: first.from,
            to: last.to,
            kind: longestKind(tree, run),
          },
        });
      run = [];
    };
    for (const id of ids) {
      const frame = tree.byId.get(id);
      if (frame === undefined || !touching(frame)) continue;
      const a0 = axis.x(Math.max(frame.from, view.lo));
      const a1 = axis.x(Math.min(frame.to, view.hi));
      if (a1 - a0 < minPx) {
        run.push(frame);
        // A group is closed once it is wide enough to be told from its neighbours: one bar for the whole of a long turn would be the whole
        // view, and a tap on it would zoom to the same picture. Several groups, each smaller, always show more when opened.
        if (a1 - axis.x(Math.max((run[0] as Frame).from, view.lo)) >= Math.max(24, minPx * 4)) flush();
        continue;
      }
      flush();
      rects.push({ id: frame.id, a0, a1, depth: frame.depth });
      walk(frame.children);
    }
    flush();
  };
  walk(tree.roots);
  return rects;
}

/** The frames from the top down to the one that holds the whole view, or none when the view is the whole axis. */
export function chainOf(tree: FlameTree, view: { readonly lo: number; readonly hi: number }): readonly Frame[] {
  if (view.lo <= tree.from + 1 && view.hi >= tree.to - 1) return [];
  const chain: Frame[] = [];
  let ids = tree.roots;
  for (;;) {
    const holder = ids
      .map(id => tree.byId.get(id))
      .find((frame): frame is Frame => frame !== undefined && frame.from <= view.lo + 1 && frame.to >= view.hi - 1);
    if (holder === undefined) break;
    chain.push(holder);
    ids = holder.children;
  }
  return chain;
}

/** The view a frame zooms to: its own range. */
export const viewOf = (frame: Frame): { lo: number; hi: number } => ({ lo: frame.from, hi: frame.to });

// ---------------------------------------------------------------------------------------------------------------- reading it

/** A whole percent that is never 0 for something that is not nothing, and never above 100. */
export const percentOf = (part: number, whole: number): number =>
  whole > 0 && part > 0 ? Math.min(100, Math.max(1, Math.round((part / whole) * 100))) : 0;

/** What a frame says when it is hovered or focused: its name, its own time, its total and its share. */
export function frameReadout(tree: FlameTree, frame: Frame, scope: string): string {
  const own =
    frame.self > 0 && frame.self !== frame.ms
      ? `own ${frame.atLeast === true ? 'at least ' : ''}${formatDuration(frame.self)}, `
      : '';
  const stretches = frame.count > 1 ? `, ${String(frame.count)} stretches` : '';
  const failed = frame.failed > 0 ? `, ${String(frame.failed)} failed` : '';
  const word = frame.kind === undefined || frame.role === 'kind' ? '' : ` · ${KIND_WORD[frame.kind]}`;
  const wait = frame.waiting ? ' · waiting' : '';
  const short = frame.folded === undefined ? '' : ` · ${String(frame.folded)} short stretches together`;
  const floor = frame.atLeast === true ? 'at least ' : '';
  // a zoom cut it: this is the part in view, never told as the frame's whole time
  const total = frame.clipped === true ? 'in view' : 'total';
  return `${frame.name}${word}${wait}${short} · ${own}${total} ${floor}${formatDuration(frame.ms)}, ${String(percentOf(frame.ms, tree.total))}% of ${scope}${stretches}${failed}`;
}

/** A group of thin bars holds a floor when one of them is a name whose kind has an "other" cell and that cell is not in the group. */
export function groupIsFloor(tree: FlameTree, ids: readonly string[]): boolean {
  const frames = ids.flatMap(id => {
    const frame = tree.byId.get(id);
    return frame === undefined ? [] : [frame];
  });
  return frames.some(frame => frame.atLeast === true) && !frames.some(frame => frame.role === 'other');
}

/** The readout of several thin frames folded into one. */
export const foldedReadout = (tree: FlameTree, ms: number, count: number, scope: string, atLeast = false): string =>
  `${String(count)} short bars together · ${atLeast ? 'at least ' : ''}${formatDuration(ms)}, ${String(percentOf(ms, tree.total))}% of ${scope} · zoom in to see each one`;

/**
 * Marks the frames of a zoomed picture whose whole is bigger than what is drawn: a zoom cuts the window, so a turn whose other half is out
 * of view would be told as if it were the whole turn. `whole` is the same picture made from the whole read, with ids that do not move.
 */
export function markClipped(tree: FlameTree, whole: FlameTree | undefined): FlameTree {
  if (whole === undefined) return tree;
  const frames = tree.frames.map(frame => {
    // a run of one kind starts at the first span in view, so its id changes with the zoom: the whole picture's bar of the same turn and kind
    // that covers it is the one to compare with
    const all =
      whole.byId.get(frame.id) ??
      (frame.role === 'kind' && frame.parent !== undefined
        ? whole.frames.find(
            each =>
              each.parent === frame.parent &&
              each.role === 'kind' &&
              each.kind === frame.kind &&
              each.waiting === frame.waiting &&
              each.from <= frame.from + 1 &&
              each.to >= frame.to - 1,
          )
        : undefined);
    return frame.clipped === true || all === undefined || all.ms <= frame.ms + 1
      ? frame
      : { ...frame, clipped: true as const };
  });
  return { ...tree, frames, byId: new Map(frames.map(frame => [frame.id, frame])) };
}

/** The words for a search. A frame matches by its name or the word of its kind. */
export function searchFrames(tree: FlameTree, query: string): { ids: ReadonlySet<string>; ms: number } {
  const needle = query.trim().toLowerCase();
  if (needle === '') return { ids: new Set(), ms: 0 };
  const ids = new Set<string>();
  let ms = 0;
  const walk = (id: string, covered: boolean): void => {
    const frame = tree.byId.get(id);
    if (frame === undefined) return;
    const hit = `${frame.name} ${frame.kind === undefined ? '' : KIND_WORD[frame.kind]}`.toLowerCase().includes(needle);
    if (hit) {
      ids.add(id);
      // a match inside a match is counted once: the time of the outer one holds it
      if (!covered) ms += frame.ms;
    }
    for (const child of frame.children) walk(child, covered || hit);
  };
  for (const root of tree.roots) walk(root, false);
  return { ids, ms };
}

/** The frames with the most time of their own, for the table under the chart (what a screen reader reads instead of the picture). */
export function topFrames(tree: FlameTree, count: number): readonly Frame[] {
  return tree.frames
    .filter(frame => frame.self > 0)
    .sort((a, b) => b.self - a.self || a.id.localeCompare(b.id))
    .slice(0, count);
}

/** The path of a frame, `Turn 3 › Builds and tests › Tests (bun)`, for the table and a screen reader. */
export function pathOf(tree: FlameTree, frame: Frame): string {
  const names: string[] = [];
  for (
    let at: Frame | undefined = frame;
    at !== undefined;
    at = at.parent === undefined ? undefined : tree.byId.get(at.parent)
  )
    names.unshift(at.name);
  return names.join(' › ');
}

/** The tone of a frame: its kind's colour, or a neutral for a turn or a ferret. */
export const kindTone = (kind: TimeKind | undefined): string =>
  kind === undefined ? 'var(--fg-soft)' : KIND_TONE[kind];
export const toneOf = (frame: Frame): string => kindTone(frame.kind);

// ---------------------------------------------------------------------------------------------------------------- the background

export interface BesideBar {
  readonly id: string;
  readonly name: string;
  readonly kind: TimeKind;
  readonly from: number;
  readonly to: number;
  readonly endKnown: boolean;
  readonly failed: boolean;
  readonly row: number;
}

/**
 * The commands left running in the background, on the same axis, packed into rows so that none overlaps another. They are "not in
 * the totals": they ran beside the ferret, and the chart says so. The filters apply to them too.
 */
export function buildBeside(
  beside: TimeAnalysis['beside'],
  left: Filters,
  window: { readonly from: number; readonly to: number },
): readonly BesideBar[] {
  const kept = beside
    .filter(row => row.to > window.from && row.from < window.to && !isLeftOut(left, row))
    .slice()
    .sort((a, b) => a.from - b.from || a.to - b.to);
  const ends: number[] = [];
  return kept.map(row => {
    let slot = ends.findIndex(end => end <= row.from);
    if (slot < 0) slot = ends.length;
    ends[slot] = row.to;
    return {
      id: `b:${row.kind}:${String(row.from)}-${String(row.to)}`,
      name: spanLabel(row),
      kind: row.kind,
      from: row.from,
      to: row.to,
      endKnown: row.endKnown,
      failed: row.failed === true,
      row: slot,
    };
  });
}

/** The ids of the frames a cell sits in, top to bottom (kind, what ran, program), as `buildAddedUp` makes them. `prefix` is a pack lane's `f:<ferret>/`. */
export function frameIdsOfRow(row: TimeBreakdownRow, prefix = ''): readonly string[] {
  const kind = `${prefix}k:${row.kind}`;
  const what = whatOf(row);
  if (what.name === '') return [kind];
  const middle = `${kind}/w:${what.key}`;
  const program = programOf(row, what.name);
  return program === undefined ? [kind, middle] : [kind, middle, `${middle}/n:${program}`];
}

const cellKey = (row: TimeBreakdownRow): string =>
  [row.kind, row.waiting, row.command ?? '', row.tool ?? '', row.target ?? '', row.other === true].join('\u0000');

/**
 * KEEPS A NAME ON SCREEN. The daemon pours a name into its `other` cell when another name overtakes it (the 200th place, the 32nd in a
 * pack) and can bring it back on a later read. A frame the reader has zoomed to must not vanish for that: a cell of `previous` that is in
 * `frameId` and is missing from `next` takes back what it had from the `other` cell of its kind, at most what `other` holds now. The sum
 * does not change, only the split, and a name kept so is "at least this much", as every named cell is once an `other` exists.
 */
export function keepNames(
  next: readonly TimeBreakdownRow[],
  previous: readonly TimeBreakdownRow[] | undefined,
  frameId: string | undefined,
  prefix = '',
): readonly TimeBreakdownRow[] {
  if (frameId === undefined || previous === undefined) return next;
  const have = new Set(next.map(cellKey));
  const out = [...next];
  for (const row of previous) {
    if (row.other === true || have.has(cellKey(row)) || !frameIdsOfRow(row, prefix).includes(frameId)) continue;
    const at = out.findIndex(cell => cell.other === true && cell.kind === row.kind && cell.waiting === row.waiting);
    const home = out[at];
    if (home === undefined) continue;
    const ms = Math.min(row.ms, home.ms);
    if (ms <= 0) continue;
    const count = Math.min(row.count, home.count);
    out[at] = { ...home, ms: home.ms - ms, count: home.count - count };
    out.push({ ...row, ms, count });
  }
  return out.filter(row => row.ms > 0 || row.count > 0);
}

/** The same for a pack: the zoomed frame's id starts with its lane (`f:<ferret>/`), and only that lane's cells are looked at. */
export function keepLaneNames(
  next: TimePack['lanes'],
  previous: TimePack['lanes'] | undefined,
  frameId: string | undefined,
): TimePack['lanes'] {
  if (frameId === undefined || previous === undefined) return next;
  return next.map(lane => {
    const prefix = `f:${lane.ferret}/`;
    const before = previous.find(each => each.ferret === lane.ferret)?.breakdown;
    if (lane.breakdown === undefined || !frameId.startsWith(prefix)) return lane;
    const kept = keepNames(lane.breakdown, before, frameId.slice(prefix.length));
    return kept === lane.breakdown ? lane : { ...lane, breakdown: [...kept] };
  });
}

// ---------------------------------------------------------------------------------------------------------------- the way back

/** What was tapped, as the page holds it: the frame (its id), or a group of thin neighbours (its first and last id), and the range it shows. */
export interface ZoomTarget {
  readonly ids: readonly string[];
  readonly view: { readonly lo: number; readonly hi: number };
  /** How many bars a group stands for (all their ids are held: a group is the bars tapped, not a range). */
  readonly count?: number;
}

/** One step of the way back: its words, and where it goes. */
export interface Crumb {
  readonly id: string;
  readonly name: string;
  readonly target: ZoomTarget;
}

const targetOfFrame = (frame: Frame): ZoomTarget => ({ ids: [frame.id], view: viewOf(frame) });

/** What a tap on a drawn bar zooms to: the bar's frame, or the group of frames a folded bar stands for. */
export function targetOfRect(tree: FlameTree, rect: Rect): ZoomTarget | undefined {
  if (rect.folded !== undefined) {
    const ids = rect.folded.ids;
    return { ids, view: { lo: rect.folded.from, hi: rect.folded.to }, count: ids.length };
  }
  const frame = tree.byId.get(rect.id);
  return frame === undefined ? undefined : targetOfFrame(frame);
}

/**
 * What a zoom is NOW in `tree`. A frame is itself while it is there. A group is the bars that were tapped while ALL of them are there, under
 * one parent, with no other bar between them; when a live read has gone past that (a name poured into "other", two bars that swapped places
 * with another one between), the zoom is its parent's, never a blank and never bars nobody tapped.
 */
export function effectiveZoom(tree: FlameTree, target: ZoomTarget | undefined): ZoomTarget | undefined {
  if (target === undefined) return undefined;
  const present = target.ids.flatMap(id => {
    const frame = tree.byId.get(id);
    return frame === undefined ? [] : [frame];
  });
  const first = present[0];
  if (first === undefined) return undefined;
  if (target.ids.length === 1) return targetOfFrame(first);
  const parent = first.parent;
  const siblings = parent === undefined ? tree.roots : (tree.byId.get(parent)?.children ?? []);
  const places = target.ids.map(id => siblings.indexOf(id));
  const together =
    present.length === target.ids.length &&
    present.every(frame => frame.parent === parent) &&
    places.every(place => place >= 0) &&
    Math.max(...places) - Math.min(...places) + 1 === target.ids.length;
  if (together)
    return {
      ids: target.ids,
      count: target.count ?? target.ids.length,
      view: { lo: Math.min(...present.map(frame => frame.from)), hi: Math.max(...present.map(frame => frame.to)) },
    };
  const up = parent === undefined ? undefined : tree.byId.get(parent);
  return up === undefined ? undefined : targetOfFrame(up);
}

/** The range a zoom shows NOW: its frames' own range, which moves when a live read adds time before it. */
export function zoomView(tree: FlameTree, target: ZoomTarget | undefined): { lo: number; hi: number } | undefined {
  const now = effectiveZoom(tree, target);
  return now === undefined ? undefined : { lo: now.view.lo, hi: now.view.hi };
}

/** The way back from a zoom, top first: the frames above what was tapped, then the tapped frame (or the group, as "N short bars"). */
export function crumbsOfZoom(tree: FlameTree, asked: ZoomTarget | undefined): readonly Crumb[] {
  const target = effectiveZoom(tree, asked);
  const first = target === undefined ? undefined : tree.byId.get(target.ids[0] as string);
  if (target === undefined || first === undefined) return [];
  const above: Frame[] = [];
  for (let up = first.parent === undefined ? undefined : tree.byId.get(first.parent); up !== undefined; ) {
    above.unshift(up);
    up = up.parent === undefined ? undefined : tree.byId.get(up.parent);
  }
  const crumbs: Crumb[] = above.map(frame => ({ id: frame.id, name: frame.name, target: targetOfFrame(frame) }));
  if (target.ids.length === 1) crumbs.push({ id: first.id, name: first.name, target: targetOfFrame(first) });
  else
    crumbs.push({
      id: `${first.id}+`,
      name: `${String(target.count ?? target.ids.length)} short bars`,
      target,
    });
  return crumbs;
}

/** The way back in order: the frames of the WHOLE picture that hold the window (a zoom cuts the frames it draws, so their ranges are not the whole). */
export function crumbsOfWindow(
  whole: FlameTree,
  window: { readonly lo: number; readonly hi: number },
): readonly Crumb[] {
  return chainOf(whole, window).map(frame => ({ id: frame.id, name: frame.name, target: targetOfFrame(frame) }));
}

/** Where Escape goes: the nearest step back that shows MORE than the view does (a child as wide as its parent is no step back), or all of it. */
export function stepBack(
  crumbs: readonly Crumb[],
  view: { readonly lo: number; readonly hi: number },
): ZoomTarget | undefined {
  const span = view.hi - view.lo;
  for (let at = crumbs.length - 1; at >= 0; at -= 1) {
    const crumb = crumbs[at] as Crumb;
    if (crumb.target.view.hi - crumb.target.view.lo > span + 1) return crumb.target;
  }
  return undefined;
}
