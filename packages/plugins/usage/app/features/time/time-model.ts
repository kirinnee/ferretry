/**
 * WHAT THE TIME PAGE SAYS, as numbers and words. Pure and total: it turns one `TimeAnalysis` into the rows, the headline and
 * the bars the page draws, so every sentence and every share is a table in a test and the components only lay them out.
 *
 * It never invents a number the daemon did not send: a total the records do not explain is "Nothing recorded", a cost that
 * could not be priced is said so.
 */
import type { OverviewBar, TimelineBar, TimelineLane } from '@ferretry/app/ui';
import type { TimeAnalysis, TimeBeside, TimeCostParts, TimeKind, TimeSpan, TimeTurn } from '../../../contract/index.ts';
import { usdText } from '../context/format.ts';
import { formatDuration } from './format.ts';
import { countedMs, type LeftOut, NOTHING_LEFT_OUT, notCounted } from './left-out.ts';

export type TimeUnit = 'time' | 'cost';

/** The words of each kind of time, as the owner chose them. */
export const KIND_WORD: Readonly<Record<TimeKind, string>> = {
  model: 'Model thinking',
  build: 'Builds and tests here',
  ci: 'Waiting for CI',
  sleep: 'Waiting in a sleep',
  command: 'Other commands and tools',
  ferret: 'Waiting for another ferret',
  you: 'Waiting for you',
  idle: 'Idle until you wrote',
  none: 'Nothing recorded',
};

/**
 * Theme tokens only; waiting is told by stripes, never by this colour alone. The kinds that are work take `--viz-n`; the two that
 * are not (idle, nothing recorded) take two quiet neutrals, and NO kind takes `--accent`, which is the model's colour in some themes
 * (tests/unit/app/time-kind-colours.test.ts holds every theme to "no two kinds alike").
 */
export const KIND_TONE: Readonly<Record<TimeKind, string>> = {
  model: 'var(--viz-1)',
  build: 'var(--viz-2)',
  command: 'var(--viz-3)',
  ci: 'var(--viz-4)',
  ferret: 'var(--viz-5)',
  you: 'var(--viz-6)',
  sleep: 'var(--viz-7)',
  idle: 'var(--fg-soft)',
  none: 'var(--border-strong)',
};

/** A turn is no category of cost, so it has no category colour: the parts under it carry those. */
export const TURN_TONE = 'var(--fg-soft)';

/** The four parts of what a turn cost, in the order they are listed, with the words the page shows. */
const COST_PARTS = [
  { key: 'cached', word: 'Context sent again (from cache)', tone: 'var(--viz-1)' },
  { key: 'rebuilt', word: 'Cache rebuilt after a long wait', tone: 'var(--viz-4)' },
  { key: 'fresh', word: 'New text read', tone: 'var(--viz-3)' },
  { key: 'output', word: 'Written by the model', tone: 'var(--viz-5)' },
] as const satisfies readonly { key: keyof TimeCostParts; word: string; tone: string }[];

export interface BreakdownRow {
  /** How many of its spans failed (a build or test that exited with an error); 0 for a part of the cost. */
  readonly failed: number;
  readonly key: string;
  readonly word: string;
  readonly tone: string;
  readonly striped: boolean;
  readonly value: number;
  /** Whole percent; the rows add up to 100. */
  readonly share: number;
  /** Drawn as an outline only (idle and nothing recorded are not work): a different FORM, so no colour has to carry the difference. */
  readonly hollow?: boolean;
  /** Hollow with a dashed outline: told from the other hollow kind by its form, since two quiet neutrals can sit close in a theme. */
  readonly dashed?: boolean;
}

/** The kinds that are not work: idle and "Nothing recorded" are drawn hollow, in every theme. */
export const HOLLOW_KINDS: ReadonlySet<TimeKind> = new Set<TimeKind>(['idle', 'none']);

/** Of the two hollow kinds, "Nothing recorded" has a dashed outline and idle a solid one. */
export const DASHED_KINDS: ReadonlySet<TimeKind> = new Set<TimeKind>(['none']);

/**
 * Whole-percent shares that add up to exactly 100 (the largest remainders take the spare points), where a part that is not
 * zero is never shown as 0%: it takes one point from the largest part.
 */
export function sharesOf(values: readonly number[]): readonly number[] {
  const total = values.reduce((sum, value) => sum + value, 0);
  if (!(total > 0)) return values.map(() => 0);
  const exact = values.map(value => (value / total) * 100);
  const shares = exact.map(Math.floor);
  const order = exact
    .map((value, index) => ({ index, rest: value - Math.floor(value) }))
    .sort((a, b) => b.rest - a.rest);
  for (let spare = 100 - shares.reduce((sum, share) => sum + share, 0), at = 0; spare > 0; spare -= 1, at += 1) {
    const slot = order[at % order.length];
    if (slot !== undefined) shares[slot.index] = (shares[slot.index] ?? 0) + 1;
  }
  values.forEach((value, index) => {
    if (value > 0 && shares[index] === 0) {
      const largest = shares.indexOf(Math.max(...shares));
      shares[index] = 1;
      shares[largest] = (shares[largest] ?? 1) - 1;
    }
  });
  return shares;
}

const withShares = (rows: readonly Omit<BreakdownRow, 'share'>[]): readonly BreakdownRow[] => {
  const shares = sharesOf(rows.map(row => row.value));
  return rows.map((row, index) => ({ ...row, share: shares[index] ?? 0 }));
};

/**
 * How many commands failed, per kind, each once: a failed command left running is marked on its row BESIDE the ferret only (its
 * polls are not), and any other failed command on its span in the main lane.
 */
const failuresOf = (analysis: TimeAnalysis): ReadonlyMap<TimeKind, number> => {
  const failures = new Map<TimeKind, number>();
  for (const span of [...analysis.main, ...analysis.beside])
    if (span.failed === true) failures.set(span.kind, (failures.get(span.kind) ?? 0) + (span.failures ?? 1));
  return failures;
};

/** Kinds that failed only in the background and have no time of their own in the totals, so no row to say it on. */
export function backgroundFailures(
  analysis: TimeAnalysis,
  rows: readonly BreakdownRow[],
  leftOut: LeftOut = NOTHING_LEFT_OUT,
): readonly { readonly word: string; readonly failed: number }[] {
  const shown = new Set(rows.map(row => row.key));
  return [...failuresOf(analysis)]
    .filter(([kind]) => !shown.has(kind) && !leftOut.has(kind))
    .map(([kind, failed]) => ({ word: KIND_WORD[kind], failed }));
}

/**
 * Where the time went: one row per kind (waiting and working of a kind together), largest first, of the kinds that are counted (the
 * ones in `leftOut` have no row, and the shares are of what is counted). A row is striped when all of it was waiting.
 */
export function timeRows(analysis: TimeAnalysis, leftOut: LeftOut = NOTHING_LEFT_OUT): readonly BreakdownRow[] {
  const kinds = new Map<TimeKind, { ms: number; working: number }>();
  const failures = failuresOf(analysis);
  for (const total of analysis.totals) {
    const row = kinds.get(total.kind) ?? { ms: 0, working: 0 };
    row.ms += total.ms;
    if (!total.waiting) row.working += total.ms;
    kinds.set(total.kind, row);
  }
  const rows = [...kinds.entries()]
    .filter(([kind, row]) => row.ms > 0 && !leftOut.has(kind))
    .map(([kind, row]) => ({
      key: kind,
      word: KIND_WORD[kind],
      tone: KIND_TONE[kind],
      striped: row.working === 0,
      value: row.ms,
      failed: failures.get(kind) ?? 0,
      hollow: HOLLOW_KINDS.has(kind),
      dashed: DASHED_KINDS.has(kind),
    }))
    .sort((a, b) => b.value - a.value);
  return withShares(rows);
}

/** The kinds left out that have time, largest first, as rows with no share: they sit at the end of the list, dimmed. */
export function leftOutRows(analysis: TimeAnalysis, leftOut: LeftOut): readonly BreakdownRow[] {
  return notCounted(analysis, leftOut).map(each => ({
    key: each.kind,
    word: KIND_WORD[each.kind],
    tone: KIND_TONE[each.kind],
    striped: false,
    value: each.ms,
    failed: 0,
    share: 0,
    hollow: HOLLOW_KINDS.has(each.kind),
    dashed: DASHED_KINDS.has(each.kind),
  }));
}

/** Where the money went: the four parts of the cost, largest first. */
export function costRows(analysis: TimeAnalysis): readonly BreakdownRow[] {
  const rows = COST_PARTS.map(part => ({
    key: part.key,
    word: part.word,
    tone: part.tone,
    striped: false,
    failed: 0,
    value: analysis.cost.parts[part.key],
  }))
    .filter(row => row.value > 0)
    .sort((a, b) => b.value - a.value);
  return withShares(rows);
}

export interface Headline {
  readonly say: string;
  readonly sub: string;
}

const msOf = (analysis: TimeAnalysis, kinds: readonly TimeKind[], leftOut: LeftOut): number =>
  analysis.totals
    .filter(total => kinds.includes(total.kind) && !leftOut.has(total.kind))
    .reduce((sum, total) => sum + total.ms, 0);

/** How the largest kind of time is named when it is not builds, tests and CI. */
const LARGEST_SENTENCE: Readonly<Record<Exclude<TimeKind, 'build' | 'ci'>, (spent: string, wall: string) => string>> = {
  model: (spent, wall) => `${spent} of ${wall} was spent on model thinking.`,
  sleep: (spent, wall) => `${spent} of ${wall} was spent waiting in a sleep.`,
  command: (spent, wall) => `${spent} of ${wall} went on other commands and tools.`,
  ferret: (spent, wall) => `${spent} of ${wall} was spent waiting for another ferret.`,
  you: (spent, wall) => `${spent} of ${wall} was spent waiting for you.`,
  idle: (spent, wall) => `${spent} of ${wall} was idle until you wrote.`,
  none: (spent, wall) => `No record explains ${spent} of ${wall}.`,
};

/** What the builds-and-CI group is called when one of its two kinds is left out: only what is counted is named. */
const buildsGroup = (
  leftOut: LeftOut,
): { readonly name: string; readonly went: (spent: string, wall: string) => string } => {
  if (leftOut.has('ci'))
    return { name: 'Builds and tests', went: (spent, wall) => `${spent} of ${wall} went on builds and tests.` };
  if (leftOut.has('build'))
    return { name: 'Waiting for CI', went: (spent, wall) => `${spent} of ${wall} was spent waiting for CI.` };
  return { name: 'Builds, tests and CI', went: (spent, wall) => `${spent} of ${wall} went on builds, tests and CI.` };
};

/** The one sentence over the page for a duration: builds, tests and CI when they are the largest group, else the honest largest. */
export function durationHeadline(analysis: TimeAnalysis, leftOut: LeftOut = NOTHING_LEFT_OUT): Headline {
  if (analysis.wallMs <= 0) return { say: 'No time has been recorded yet.', sub: '' };
  // The sentence speaks of what is counted: the same set the shares and the timeline read.
  const wall = countedMs(analysis, leftOut);
  if (wall <= 0) return { say: 'Every kind of time is left out, so there is nothing to count.', sub: '' };
  const builds = msOf(analysis, ['build', 'ci'], leftOut);
  const model = msOf(analysis, ['model'], leftOut);
  const others = (Object.keys(LARGEST_SENTENCE) as (keyof typeof LARGEST_SENTENCE)[])
    .filter(kind => !leftOut.has(kind))
    .map(kind => ({ kind, ms: msOf(analysis, [kind], leftOut) }))
    .sort((a, b) => b.ms - a.ms);
  const top = others[0];
  const wallText = formatDuration(wall);
  const eachOnce = 'Each minute is counted once.';
  const group = buildsGroup(leftOut);
  if (builds > 0 && (top === undefined || builds >= top.ms))
    return {
      say: group.went(formatDuration(builds), wallText),
      // A kind left out is not told as 0: its sentence is simply not said.
      sub: leftOut.has('model') ? eachOnce : `The model itself worked for ${formatDuration(model)}. ${eachOnce}`,
    };
  if (top === undefined) return { say: `${wallText} was recorded.`, sub: eachOnce };
  return {
    say: LARGEST_SENTENCE[top.kind](formatDuration(top.ms), wallText),
    sub: builds > 0 ? `${group.name} took ${formatDuration(builds)}. ${eachOnce}` : eachOnce,
  };
}

/** The one sentence over the page for a cost: the total, the turns and what long waits made it pay again. */
export function costHeadline(analysis: TimeAnalysis): Headline {
  const { cost, turnsTotal } = analysis;
  const turns = `${String(turnsTotal)} ${turnsTotal === 1 ? 'turn' : 'turns'}`;
  // No amount and a reason: the cost is not known, which is not the same as nothing spent.
  if (cost.usdMicros === 0 && (cost.why !== undefined || cost.unpricedCalls > 0))
    return {
      say: 'Cost not known.',
      sub:
        cost.why ?? `${String(cost.unpricedCalls)} ${cost.unpricedCalls === 1 ? 'call' : 'calls'} could not be priced.`,
    };
  const waits = cost.parts.rebuilt > 0 ? ` ${usdText(cost.parts.rebuilt)} of it was paid because of long waits.` : '';
  const say = `${usdText(cost.usdMicros)} in ${turns}.${waits}`;
  if (cost.unpricedCalls > 0)
    return {
      say,
      sub: `${String(cost.unpricedCalls)} ${cost.unpricedCalls === 1 ? 'call' : 'calls'} could not be priced${cost.why === undefined ? '' : `: ${cost.why}`}`,
    };
  return {
    say,
    sub:
      cost.parts.rebuilt > 0
        ? 'After a long wait the saved context expires, and the next turn pays to store it again.'
        : 'Priced at list prices, as Context prices it.',
  };
}

/** The words of a command's kind; a kind this table does not know yet is shown as its own name, so a new word never breaks the page. */
const COMMAND_WORD: Readonly<Record<string, string>> = {
  test: 'Tests',
  typecheck: 'Type check',
  lint: 'Lint',
  build: 'Build',
  install: 'Install',
  git: 'git',
  ci: 'Waiting for CI',
  sleep: 'Sleep',
  ferret: 'Waiting for another ferret',
  search: 'Search',
};

/** The words of a command word: `test` is "Tests". */
export const commandWord = (command: string): string => COMMAND_WORD[command] ?? command;

const NAMED_ALONE: ReadonlySet<string> = new Set(['git', 'ci', 'sleep', 'ferret']);

/** A tool that runs a shell command: its name says nothing the command's own first word does not. */
const SHELL_TOOL = /^(bash|shell|exec_command|local_shell|exec)$/i;

/**
 * The words on one span: `Turn 8`, `Tests (bun)`, `git`, `Read time.ts`; never a command line (the daemon sends only a
 * command's first word). A gap has the words of its kind.
 */
export function spanLabel(span: Pick<TimeSpan, 'kind' | 'turn' | 'tool' | 'target' | 'command' | 'folded'>): string {
  if (span.folded !== undefined) return `${String(span.folded)} short stretches`;
  if (span.command !== undefined) {
    const word = COMMAND_WORD[span.command] ?? span.command;
    // What a wait watches (`gh`, `fy`) and git's own name add nothing to its words.
    return span.target === undefined || span.target === word || NAMED_ALONE.has(span.command)
      ? word
      : `${word} (${span.target})`;
  }
  if (span.tool !== undefined) {
    if (SHELL_TOOL.test(span.tool)) return span.target ?? 'Command';
    return span.target === undefined ? span.tool : `${span.tool} ${span.target}`;
  }
  if (span.kind === 'model') return span.turn === undefined ? KIND_WORD.model : `Turn ${String(span.turn)}`;
  return KIND_WORD[span.kind];
}

/** A bar's stable key: the same span has the same key in the whole picture and in a finer read, so a list row finds it. */
export const spanKey = (span: Pick<TimeSpan, 'kind' | 'from' | 'to'>, lane = 'm'): string =>
  `${lane}:${span.kind}:${String(span.from)}-${String(span.to)}`;

export interface ClockFor {
  /** A place on the axis (ms from the start) as a time of day, with seconds when asked. */
  readonly at: (offset: number, seconds: boolean) => string;
}

const percent = (part: number, whole: number): number =>
  whole > 0 ? Math.max(1, Math.round((part / whole) * 100)) : 0;

function spanBar(
  span: TimeSpan | TimeBeside,
  lane: string,
  wall: number,
  clock: ClockFor['at'],
  leftOut: LeftOut,
): TimelineBar {
  const label = spanLabel(span);
  const length = span.to - span.from;
  // A short stretch is told to the second; a long one to the minute.
  const seconds = length < 600_000;
  const when = `${clock(span.from, seconds)} to ${clock(span.to, seconds)}`;
  const open = 'endKnown' in span && !span.endKnown;
  const first =
    span.folded === undefined
      ? `${label} · ${formatDuration(length)}, ${when}${span.failed === true ? ` · ${String(span.failures ?? 1)} failed` : ''}${open ? ' · end not recorded' : ''}`
      : `${label} of ${KIND_WORD[span.kind]} · together ${formatDuration(length)}, ${when}`;
  const second =
    span.folded === undefined
      ? `${KIND_WORD[span.kind]} · ${String(percent(length, wall))}% of the whole time`
      : 'Zoom in to see each one.';
  return {
    key: spanKey(span, lane),
    from: span.from,
    to: span.to,
    label,
    tone: KIND_TONE[span.kind],
    striped: span.waiting,
    ...(span.failed === true ? { failed: true } : {}),
    readout: `${first}\n${second}`,
    group: span.kind,
    // A left-out kind is drawn dimmed: it is on the timeline, and not counted.
    ...(leftOut.has(span.kind) ? { dim: true } : {}),
  };
}

/** The strip over the whole length: only where each span is and how it looks, built from the whole read so it stays full while a finer one is drawn. */
export const overviewOf = (analysis: TimeAnalysis): readonly OverviewBar[] =>
  analysis.main.map(span => ({ from: span.from, to: span.to, tone: KIND_TONE[span.kind], striped: span.waiting }));

/** The lanes of the duration timeline: what the ferret was doing, and (only when there are any) what ran beside it. */
export function timeLanes(
  analysis: TimeAnalysis,
  clock: ClockFor['at'],
  leftOut: LeftOut = NOTHING_LEFT_OUT,
): readonly TimelineLane[] {
  const lanes: TimelineLane[] = [
    {
      key: 'main',
      label: 'What it was doing',
      bars: analysis.main.map(span => spanBar(span, 'm', analysis.wallMs, clock, leftOut)),
    },
  ];
  if (analysis.beside.length > 0)
    lanes.push({
      key: 'beside',
      label: 'In the background, not in the totals',
      short: 'Background, not in totals',
      bars: analysis.beside.map(span => spanBar(span, 'b', analysis.wallMs, clock, leftOut)),
    });
  return lanes;
}

/** The length of the cost axis: the whole cost, or the sum of the turns drawn when that is larger. */
export const costAxisLength = (analysis: TimeAnalysis): number =>
  Math.max(
    analysis.cost.usdMicros,
    analysis.turns.reduce((sum, turn) => sum + (turn.usdMicros ?? 0), 0),
    1,
  );

export interface CostTimeline {
  readonly lanes: readonly TimelineLane[];
  /** Where on the cost axis the turns shown start: they are the newest turns when there are more than the daemon sent. */
  readonly start: number;
  readonly length: number;
  /** Turns drawn, and turns with no price (not drawn: they have no width). */
  readonly unpriced: number;
}

/** The cost timeline: one axis of money spent, a bar per turn and, under it, the four parts of each turn. */
export function costTimeline(analysis: TimeAnalysis, clock: ClockFor['at']): CostTimeline {
  const priced = analysis.turns.filter(turn => turn.usdMicros !== null && turn.usdMicros > 0);
  const shown = priced.reduce((sum, turn) => sum + (turn.usdMicros ?? 0), 0);
  const total = costAxisLength(analysis);
  const start = total - shown;
  const turnBars: TimelineBar[] = [];
  const partBars: TimelineBar[] = [];
  let at = start;
  for (const turn of priced) {
    const price = turn.usdMicros ?? 0;
    const when = clock(turn.from, false);
    turnBars.push({
      key: `t:${String(turn.n)}`,
      from: at,
      to: at + price,
      label: `Turn ${String(turn.n)}`,
      tone: TURN_TONE,
      readout: `Turn ${String(turn.n)} · ${usdText(price)}, ${String(percent(price, total))}% of the cost\n${when}${turn.model === null ? '' : ` · ${turn.model}`}`,
      group: 'turn',
    });
    let partAt = at;
    for (const part of COST_PARTS) {
      const value = turn.parts?.[part.key] ?? 0;
      if (value <= 0) continue;
      partBars.push({
        key: `p:${String(turn.n)}:${part.key}`,
        from: partAt,
        to: partAt + value,
        label: part.word,
        tone: part.tone,
        readout: `${part.word} · ${usdText(value)}, ${String(percent(value, total))}% of the cost\nTurn ${String(turn.n)} · ${when}`,
        group: part.key,
      });
      partAt += value;
    }
    at += price;
  }
  return {
    lanes: [
      { key: 'turns', label: 'Turns', bars: turnBars },
      { key: 'parts', label: 'What it cost', bars: partBars },
    ],
    start,
    length: total,
    unpriced: analysis.turns.length - priced.length,
  };
}

/** The dearest turns, most expensive first. */
export const dearestTurns = (analysis: TimeAnalysis, count = 5): readonly TimeTurn[] =>
  analysis.turns
    .filter(turn => turn.usdMicros !== null && turn.usdMicros > 0)
    .sort((a, b) => (b.usdMicros ?? 0) - (a.usdMicros ?? 0))
    .slice(0, count);

/** The one closed line of "Where it went": the two largest parts and their shares ("Model thinking 38%, Builds and tests here 25%"). */
export function whereSummary(rows: readonly BreakdownRow[], leftOutOnly: boolean): string {
  if (rows.length === 0) return leftOutOnly ? 'Only left-out time was recorded.' : 'Nothing to split yet.';
  return rows
    .slice(0, 2)
    .map(row => `${row.word} ${String(row.share)}%`)
    .join(', ');
}

/** The closed line of the timeline: how long it is (or what it cost) and how many pieces it has. */
export function timelineSummary(analysis: TimeAnalysis, unit: TimeUnit, leftOut: LeftOut = NOTHING_LEFT_OUT): string {
  if (unit === 'cost') {
    const turns = `${String(analysis.turnsTotal)} ${analysis.turnsTotal === 1 ? 'turn' : 'turns'}`;
    // A cost that is not known is said so, as the headline over the page does: never $0.00.
    const { cost } = analysis;
    if (cost.usdMicros === 0 && (cost.why !== undefined || cost.unpricedCalls > 0)) return `Cost not known, ${turns}`;
    return `${usdText(cost.usdMicros)} over ${turns}`;
  }
  // With a kind left out the line speaks of what is counted, as the shares and the sentence over the page do.
  const out = notCounted(analysis, leftOut).length > 0;
  // The daemon folds short neighbours into one span that says how many it holds: a stretch is each of them, not each drawn piece.
  const stretches = analysis.main
    .filter(span => !out || !leftOut.has(span.kind))
    .reduce((sum, span) => sum + (span.folded ?? 1), 0);
  const length = out ? countedMs(analysis, leftOut) : analysis.wallMs;
  return `${formatDuration(length)} ${out ? 'counted' : 'in all'}, ${String(stretches)} ${stretches === 1 ? 'stretch' : 'stretches'}`;
}

/** The closed line of "Longest waits": the longest one, or that there is none. */
export function waitsSummary(analysis: TimeAnalysis, leftOut: LeftOut = NOTHING_LEFT_OUT): string {
  // The longest wait that is COUNTED: idle (left out at the start) would name itself every time and hide everything else. When only
  // left-out waits exist, the longest of them is named.
  const longest = analysis.longestWaits.find(span => !leftOut.has(span.kind)) ?? analysis.longestWaits[0];
  return longest === undefined
    ? 'Nothing waited long enough to list.'
    : `Longest: ${spanLabel(longest)}, ${formatDuration(longest.to - longest.from)}`;
}

/** The closed line of "Dearest turns": the dearest one, or that none has a price. */
export function turnsSummary(analysis: TimeAnalysis): string {
  const dearest = dearestTurns(analysis, 1)[0];
  return dearest === undefined
    ? 'No turn has a price to list.'
    : `Dearest: Turn ${String(dearest.n)}, ${usdText(dearest.usdMicros ?? 0)}`;
}
