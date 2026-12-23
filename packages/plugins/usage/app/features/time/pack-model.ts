/**
 * WHAT THE PACK VIEW SAYS, as numbers and words. Pure and total, like `time-model.ts`: one `TimePack` in, the headline, the
 * chart's lanes, the table and the handoff picture out. It never invents a number the daemon did not send: a cost nobody could
 * read is listed as not known (never drawn as 0) and the headline says "at least".
 */
import type { TimelineBar, TimelineLane } from '@ferretry/app/ui';
import type { PackLane, TimePack } from '../../../contract/index.ts';
import { usdText } from '../context/format.ts';
import { formatDuration } from './format.ts';
import { KIND_TONE, KIND_WORD, type Headline } from './time-model.ts';

const COUNT_WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'] as const;
/** A duration never breaks across lines in a headline ("2" at the end of one, "h 10 min" at the start of the next). */
const NBSP = '\u00a0';
export const countWord = (count: number): string => COUNT_WORDS[count] ?? String(count);

export interface PackCost {
  /** The ferret's own figure; null when it is not known. */
  readonly own: number | null;
  /** Its own and everything under it, counting what is known. */
  readonly withHelpers: number;
  /** Something in it is not known or is a floor, so the figure is "at least". */
  readonly atLeast: boolean;
  /** Its own figure is a floor (it has one, with a doubt). */
  readonly ownFloor: boolean;
}

const childrenOf = (pack: TimePack): ReadonlyMap<string, readonly PackLane[]> => {
  const children = new Map<string, PackLane[]>();
  for (const lane of pack.lanes)
    if (lane.parent !== undefined) children.set(lane.parent, [...(children.get(lane.parent) ?? []), lane]);
  return children;
};

/** Every ferret's cost with its helpers: the tree is in order (a helper after its parent), so walking back sees children first. */
function costsOf(pack: TimePack): ReadonlyMap<string, PackCost> {
  const children = childrenOf(pack);
  const out = new Map<string, PackCost>();
  for (const lane of [...pack.lanes].reverse()) {
    let withHelpers = lane.usdMicros ?? 0;
    let atLeast = lane.usdMicros === null || lane.costWhy !== undefined;
    for (const child of children.get(lane.ferret) ?? []) {
      const under = out.get(child.ferret) as PackCost;
      withHelpers += under.withHelpers;
      atLeast ||= under.atLeast;
    }
    out.set(lane.ferret, {
      own: lane.usdMicros,
      withHelpers,
      atLeast: atLeast || pack.cut.includes('lanes'),
      ownFloor: lane.usdMicros !== null && lane.costWhy !== undefined,
    });
  }
  return out;
}

const waitedForFerrets = (lane: PackLane): number =>
  lane.totals.filter(total => total.kind === 'ferret').reduce((sum, total) => sum + total.ms, 0);

const nb = (ms: number): string => formatDuration(ms).replaceAll(' ', NBSP);
const ofLane = (lane: PackLane, waiting: boolean): number =>
  lane.totals.filter(total => total.waiting === waiting).reduce((sum, total) => sum + total.ms, 0);

/**
 * "6 ferrets. Two waited 65 min for other ferrets." Only what the numbers say, and only about the ferrets that were read: kind
 * `ferret` waits, never which helper; a pack read in part says how much was read and claims nothing about the rest, and one cut to
 * its first 40 says "at least" and "in the 40 shown".
 */
export function durationHeadline(pack: TimePack): Headline {
  const read = pack.lanes.filter(lane => lane.status === 'read');
  const partial = pack.cut.includes('time') || read.length < pack.lanes.length;
  const shown = pack.cut.includes('lanes');
  const waits = read.map(waitedForFerrets).filter(ms => ms > 0);
  const where = partial ? `the ${String(read.length)} read so far` : `the ${String(pack.lanes.length)} shown`;
  const waited =
    waits.length > 0
      ? `${countWord(waits.length)} waited ${partial || shown ? 'at least ' : ''}${nb(waits.reduce((sum, ms) => sum + ms, 0))} for other ferrets.`
      : `No wait for another ferret${partial || shown ? ` in ${where}` : ''}.`;
  const lead = pack.lanes[0];
  const leadSentence =
    waits.length === 0 && lead?.status === 'read' && lead.from !== null && lead.to !== null
      ? `The lead worked ${nb(ofLane(lead, false))} of ${nb(lead.to - lead.from)}. `
      : '';
  const rows = 'Each row is one ferret; a helper sits under the ferret that started it.';
  return partial
    ? { say: `Read so far: ${String(read.length)} of ${String(pack.lanes.length)} ferrets.`, sub: `${waited} ${rows}` }
    : { say: `${String(pack.lanesTotal)} ferrets. ${waited}`, sub: `${leadSentence}${rows}` };
}

/** "$18.96 for the pack: $8.16 the lead, $10.80 its helpers." With a ferret of unknown cost it says "At least". */
export function costHeadline(pack: TimePack): Headline {
  const root = pack.lanes[0];
  const total = root === undefined ? undefined : costsOf(pack).get(root.ferret);
  if (root === undefined || total === undefined || (total.withHelpers === 0 && total.atLeast))
    return { say: 'Cost not known.', sub: 'No ferret of this pack has a cost that could be read.' };
  const unknown = pack.lanes.filter(lane => lane.usdMicros === null).length;
  const split =
    root.usdMicros === null
      ? ''
      : `: ${usdText(root.usdMicros)} the lead, ${usdText(total.withHelpers - root.usdMicros)} its helpers`;
  return {
    say: `${total.atLeast ? 'At least ' : ''}${usdText(total.withHelpers)} for the pack${split}.`,
    sub: `A bar is as wide as the ferret and everything under it.${unknown === 0 ? '' : ` ${String(unknown)} ${unknown === 1 ? 'ferret has' : 'ferrets have'} no known cost: listed in the table, not drawn.`}`,
  };
}

const notRead = (lane: PackLane): boolean => lane.status === 'unread' || lane.status === 'unreadable';

/**
 * A name cut in the middle to at most `max` characters, so the end that tells ferrets apart stays ("helper-12" → "he…r-12"). The
 * full name is always in the readout and for a screen reader.
 */
export function middleCut(name: string, max: number): string {
  if (name.length <= max) return name;
  const head = max <= 6 ? 1 : 2;
  return `${name.slice(0, head)}…${name.slice(name.length - (max - head - 1))}`;
}

/** A name that goes before "(not read)" keeps the note whole on one line in the 120 px name column. */
const NOT_READ_NAME = 5;

/** Handoff columns are one eighth of a phone each. */
const COLUMN_NAME = 6;

/** "a", "a and b", "a, b and c", "a, b, c and 4 more": the first three names, then how many are left. */
export function nameList(names: readonly string[]): string {
  const shown = names.slice(0, 3);
  const more = names.length - shown.length;
  if (more > 0) return `${shown.join(', ')} and ${String(more)} more`;
  return shown.length < 2 ? shown.join('') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1) ?? ''}`;
}

/** The lane's name as the picture sets it: under its parent with └, and said when nothing of it was read. */
const laneName = (lane: PackLane): string =>
  `${lane.depth > 0 ? '└ ' : ''}${notRead(lane) ? `${middleCut(lane.name, NOT_READ_NAME)}${NBSP}(not${NBSP}read)` : lane.name}`;

/** The duration chart: one lane per ferret; tapping a name opens that ferret's own Time. */
export function durationLanes(
  pack: TimePack,
  clock: (offset: number, seconds: boolean) => string,
  open: (ferret: string, name: string) => void,
): readonly TimelineLane[] {
  return pack.lanes.map(lane => ({
    key: lane.ferret,
    label: laneName(lane),
    title: notRead(lane) ? `${lane.name} (not read)` : lane.name,
    indent: lane.depth,
    onOpen: () => open(lane.ferret, lane.name),
    bars: lane.spans.map((span, at): TimelineBar => {
      const length = span.to - span.from;
      const failed = span.failed === true ? ` · ${String(span.failures ?? 1)} failed` : '';
      return {
        key: `${lane.ferret}:${String(at)}`,
        from: span.from,
        to: span.to,
        label: KIND_WORD[span.kind],
        tone: KIND_TONE[span.kind],
        striped: span.waiting,
        ...(span.failed === true ? { failed: true } : {}),
        readout: `${lane.name} · ${KIND_WORD[span.kind]} · ${formatDuration(length)}${failed}\n${clock(span.from, length < 600_000)} to ${clock(span.to, length < 600_000)}`,
        group: span.kind,
      };
    }),
  }));
}

/** Neutral steps by depth, so a ferret never borrows the colour that means "builds" or "waiting" in Duration. */
const DEPTH_TONE = ['var(--fg)', 'var(--fg-soft)', 'var(--muted)', 'var(--pend)'] as const;
const LEVELS = ['Lead', 'Helpers', 'Their helpers', 'Deeper', 'Deeper still'] as const;

/** The cost chart on its side: a bar as wide as the ferret and everything under it, a row per level, a helper under its lead's start. */
export function costLanes(pack: TimePack): { readonly lanes: readonly TimelineLane[]; readonly length: number } {
  const costs = costsOf(pack);
  const children = childrenOf(pack);
  const root = pack.lanes[0];
  const length = Math.max(1, root === undefined ? 0 : (costs.get(root.ferret)?.withHelpers ?? 0));
  const levels: TimelineBar[][] = [];
  const place = (lane: PackLane, from: number): void => {
    const cost = costs.get(lane.ferret) as PackCost;
    if (cost.withHelpers > 0) {
      const own = cost.own === null ? 'its own cost is not known' : `its own ${usdText(cost.own)}`;
      const level = levels[lane.depth] ?? [];
      levels[lane.depth] = level;
      level.push({
        key: lane.ferret,
        from,
        to: from + cost.withHelpers,
        label: `${lane.name}${children.has(lane.ferret) ? ' and helpers' : ''} ${usdText(cost.withHelpers)}`,
        short: lane.name,
        whole: true,
        tone: DEPTH_TONE[Math.min(lane.depth, DEPTH_TONE.length - 1)] as string,
        readout: `${lane.name} · ${cost.atLeast ? 'at least ' : ''}${usdText(cost.withHelpers)} with its helpers\n${own} · ${String(Math.max(1, Math.round((cost.withHelpers / length) * 100)))}% of the pack`,
        group: lane.ferret,
      });
    }
    let at = from;
    for (const child of children.get(lane.ferret) ?? []) {
      place(child, at);
      at += costs.get(child.ferret)?.withHelpers ?? 0;
    }
  };
  if (root !== undefined) place(root, 0);
  return {
    lanes: levels.flatMap((bars, depth) =>
      bars === undefined || bars.length === 0
        ? []
        : [{ key: `level-${String(depth)}`, label: LEVELS[depth] ?? `Level ${String(depth + 1)}`, bars }],
    ),
    length,
  };
}

export interface PackRow {
  readonly lane: PackLane;
  readonly alive: number;
  readonly working: number;
  readonly waiting: number;
  readonly cost: PackCost;
}

/** The table under the chart: one row per ferret in tree order. */
export function packRows(pack: TimePack): readonly PackRow[] {
  const costs = costsOf(pack);
  return pack.lanes.map(lane => {
    const sum = (waiting: boolean): number =>
      lane.totals.filter(total => total.waiting === waiting).reduce((all, total) => all + total.ms, 0);
    return {
      lane,
      alive: (lane.to ?? 0) - (lane.from ?? 0),
      working: sum(false),
      waiting: sum(true),
      cost: costs.get(lane.ferret) as PackCost,
    };
  });
}

/** Who handed what to whom, as columns and arrows: the first 8 ferrets and the first 40 arrows among them, and how many are left out. */
const HANDOFF_LIMITS = { ferrets: 8, arrows: 40 } as const;

export function handoffDiagram(pack: TimePack, clock: (offset: number) => string) {
  const ferrets = pack.lanes.slice(0, HANDOFF_LIMITS.ferrets);
  const finished = new Set(pack.handoffs.filter(handoff => handoff.kind === 'finished').map(handoff => handoff.from));
  const column = new Map(ferrets.map((lane, index) => [lane.ferret, index] as const));
  const drawable = pack.handoffs.filter(handoff => column.has(handoff.from) && column.has(handoff.to));
  const arrows = drawable.slice(0, HANDOFF_LIMITS.arrows).map(handoff => {
    const from = column.get(handoff.from) as number;
    const to = column.get(handoff.to) as number;
    const word = handoff.kind === 'started' ? 'started' : 'finished';
    return {
      kind: handoff.kind,
      from,
      to,
      word,
      time: clock(handoff.at),
      said: `${ferrets[from]?.name ?? ''} ${handoff.kind === 'started' ? 'started' : 'finished for'} ${ferrets[to]?.name ?? ''} at ${clock(handoff.at)}`,
    };
  });
  return {
    ferrets: ferrets.map(lane => ({ name: lane.name, cut: middleCut(lane.name, COLUMN_NAME) })),
    arrows,
    hiddenFerrets: pack.lanesTotal - ferrets.length,
    hiddenArrows: pack.handoffs.length - arrows.length,
    /** Helpers shown that never said they were done and are not still running. */
    notDone: pack.lanes
      .filter(lane => lane.parent !== undefined && lane.status === 'read' && !lane.live && !finished.has(lane.ferret))
      .map(lane => lane.name),
  };
}

/** The closed line of the pack's timeline: how many ferrets, over how long. */
export function packTimelineSummary(pack: TimePack, unit: 'time' | 'cost'): string {
  const ferrets = `${String(pack.lanesTotal)} ferrets`;
  return unit === 'time'
    ? `${ferrets} over ${formatDuration(pack.wallMs)}`
    : `${ferrets}, a bar each, as wide as their cost`;
}

/** The closed line of the table: how many rows. */
export const packTableSummary = (pack: TimePack): string =>
  `${String(pack.lanes.length)} ferrets, one row each${pack.lanes.length < pack.lanesTotal ? ` (of ${String(pack.lanesTotal)})` : ''}`;

/** The closed line of who handed what to whom: how many handoffs. */
export function handoffSummary(pack: TimePack): string {
  const diagram = handoffDiagram(pack, () => '');
  const arrows = diagram.arrows.length + diagram.hiddenArrows;
  return `${String(arrows)} ${arrows === 1 ? 'handoff' : 'handoffs'} between ${String(diagram.ferrets.length + diagram.hiddenFerrets)} ferrets`;
}

/**
 * THE PACK AS IT IS NOW, from a pack the daemon said has not changed. The daemon's answer stands for the moment it was computed;
 * a lane that is still alive has been alive since, and its last bar reaches to "now". `elapsed` is the time on the PAGE's own clock
 * since the whole answer arrived (never the daemon's clock: another machine's can be minutes off). A lane that is not live, or that
 * carries a breakdown (it must add up to the length), is left as it was. A pack with nothing live is given back as it is: the same
 * object, so nothing is drawn again.
 */
export function growLive(pack: TimePack, elapsed: number): TimePack {
  const grows = (lane: TimePack['lanes'][number]): boolean =>
    lane.live && lane.to !== null && lane.spans.length > 0 && lane.breakdown === undefined;
  if (!(elapsed > 0) || !pack.lanes.some(grows)) return pack;
  const lanes = pack.lanes.map(lane => {
    if (!grows(lane)) return lane;
    const last = lane.spans[lane.spans.length - 1];
    if (last === undefined || lane.to === null) return lane;
    return {
      ...lane,
      to: lane.to + elapsed,
      spans: [...lane.spans.slice(0, -1), { ...last, to: last.to + elapsed }],
      totals: lane.totals.map(total =>
        total.kind === last.kind && total.waiting === last.waiting ? { ...total, ms: total.ms + elapsed } : total,
      ),
    };
  });
  const reach = lanes.reduce((most, lane) => Math.max(most, lane.to ?? 0), 0);
  return { ...pack, wallMs: Math.max(pack.wallMs, reach), lanes };
}
