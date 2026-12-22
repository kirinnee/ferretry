/**
 * WHAT THE "ASK TO MERGED" SECTION SAYS, worked out from what the reads brought back. Pure: no clock (`now` is a fact), no
 * network. Every figure is a recorded one: a read that was refused is "not available to you", one that failed "could not be
 * read", one nobody recorded "none recorded" or "not known". Nothing is guessed to fill a gap.
 */
import type { TimelineBar, TimelineLane } from '@ferretry/app/ui';
import { type TaskEvent, type WorkLaneId, workLaneCategory, workLaneName } from '@ferretry/plugin-board/contract';
import { clockText, durationText, sharesOf } from './format.ts';
import { assignedSpans, type LaneSegment, replayLanes } from './lanes.ts';

/** What one read brought back. */
export type Got<T> =
  | { readonly state: 'ok'; readonly value: T }
  | { readonly state: 'denied' }
  | { readonly state: 'failed' };

export interface FerretFact {
  readonly id: string;
  /** `null`: its record was not readable (a refused or failed read). */
  readonly name: string | null;
  readonly startedAt: number | null;
  /** When it ended (`finishedAt`, else the time it stopped); `null` while it runs. */
  readonly endedAt: number | null;
}
export interface PrFact {
  readonly number: number;
  readonly openedAt: number | null;
  readonly mergedAt: number | null;
  readonly state: 'unknown' | 'open' | 'closed' | 'merged';
}
export interface CheckFact {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  readonly failed: boolean;
}
export interface SpanFact {
  readonly key: string;
  readonly label: string;
  readonly from: number;
  /** `null`: still open (only when `endUnknown` is not set). */
  readonly to: number | null;
  /** It ended but nobody read when: left out of the chart, said in the line under it. */
  readonly endUnknown?: true;
}

export interface Facts {
  readonly now: number;
  readonly createdAt: number;
  /** The lane the Board stores for the task now, and the ferret it is assigned to now. */
  readonly laneId: WorkLaneId;
  readonly assignee: string | null;
  /** Whether the history was read to its first event (at most ten pages are read). */
  readonly history: Got<{ readonly events: readonly TaskEvent[]; readonly complete: boolean }>;
  /** The newest ferrets that held the task (at most ten). */
  readonly ferrets: Got<readonly FerretFact[]>;
  readonly prs: readonly PrFact[];
  readonly ci: Got<readonly CheckFact[]>;
  readonly rounds: Got<readonly SpanFact[]>;
  readonly asks: Got<readonly SpanFact[]>;
  /** "3 older review rounds are not shown." — what the read limits left out. */
  readonly older: readonly string[];
}

interface Row {
  readonly key: string;
  readonly word: string;
  readonly ms: number;
  readonly share: number;
  readonly striped: boolean;
  readonly tone: string;
}
interface Wait {
  readonly key: string;
  readonly title: string;
  readonly detail: string;
  readonly ms: number;
  readonly tone: string;
}
export interface View {
  readonly headline: string;
  readonly rows: readonly Row[];
  readonly lanes: readonly TimelineLane[];
  readonly length: number;
  readonly waits: readonly Wait[];
  /** Plain lines under the chart: what is not drawn and why. */
  readonly missing: string;
  /** Bar key → the ferret it is the bar of (a tap offers a link to it). */
  readonly ferretOf: ReadonlyMap<string, string>;
  readonly formatAxis: (offset: number) => string;
}

const LANE_TONE: Readonly<Record<WorkLaneId, string>> = {
  new: 'var(--viz-7)',
  discovery: 'var(--viz-5)',
  spec: 'var(--viz-6)',
  ready: 'var(--viz-4)',
  doing: 'var(--viz-1)',
  built: 'var(--viz-2)',
  proving: 'var(--viz-2)',
  done: 'var(--viz-3)',
  parked: 'var(--viz-8)',
};
const UNKNOWN_TONE = 'var(--pend)';
/** A stretch the task was Done while its pull request had not merged yet: Done is where waiting stops, so it is not drawn as Done. */
const MERGE_WAIT = 'merge-wait';
type Part = WorkLaneId | typeof MERGE_WAIT | null;
const partOf = (lane: WorkLaneId | null): Part => (lane === 'done' ? MERGE_WAIT : lane);
export const laneTone = (part: Part): string =>
  part === null ? UNKNOWN_TONE : part === MERGE_WAIT ? LANE_TONE.done : LANE_TONE[part];
/** A stretch is a wait unless a ferret is working in it (only the active lanes are solid). */
const isWait = (part: Part): boolean => part === null || part === MERGE_WAIT || workLaneCategory(part) !== 'active';
const laneWord = (part: Part): string =>
  part === null ? 'Not known' : part === MERGE_WAIT ? 'Waiting to be merged' : workLaneName(part);

type Ending = 'merged' | 'done' | 'dropped' | 'open';

/**
 * When the task ended and how. MERGED: it has pull requests (one closed without a merge does not count), all merged, and no
 * work after the last merge. DONE or DROPPED: it entered Done (a drop is the way in for a dropped one). Else it is still open.
 */
export function endOf(facts: Pick<Facts, 'now' | 'createdAt' | 'laneId' | 'history' | 'prs'>): {
  readonly end: number;
  readonly kind: Ending;
} {
  const events = facts.history.state === 'ok' ? facts.history.value.events : [];
  const segments = replayLanes(events, { start: facts.createdAt, end: facts.now, current: facts.laneId });
  const live = facts.prs.filter(pr => !(pr.state === 'closed' && pr.mergedAt === null));
  const merges = live.map(pr => pr.mergedAt);
  if (live.length > 0 && merges.every(at => at !== null)) {
    const last = Math.max(...(merges as number[]));
    // Work after the merge: an active stretch that begins after it, is still open, or was ended by someone other than the daemon (the watcher moves the task a minute after the merge).
    const worked = segments.some(
      segment =>
        segment.lane !== null &&
        workLaneCategory(segment.lane) === 'active' &&
        segment.to > last &&
        (segment.from > last || segment.by !== 'daemon'),
    );
    if (!worked) return { end: last, kind: 'merged' };
  }
  const tail = segments.at(-1);
  if (tail?.lane === 'done' && tail.to === facts.now)
    return { end: tail.from, kind: events.some(event => event.type === 'dropped') ? 'dropped' : 'done' };
  return { end: facts.now, kind: 'open' };
}

const GONE = { denied: 'not available to you', failed: 'could not be read' } as const;
const plural = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;

export function buildView(facts: Facts): View {
  const { end, kind } = endOf(facts);
  const start = Math.min(facts.createdAt, end);
  const length = Math.max(1, end - start);
  const across = new Date(start).toDateString() !== new Date(end).toDateString();
  const clock = (ms: number): string => clockText(ms, across);
  const clamp = (ms: number): number => Math.min(Math.max(ms, start), end) - start;
  const gaps: string[] = [];
  const lanes: TimelineLane[] = [];
  const ferretOf = new Map<string, string>();
  /** Bars that are not a wait however they are drawn (a stretch nobody recorded). */
  const notWaits = new Set<string>();
  const note = (name: string, got: Got<unknown> | undefined, empty: string): void => {
    gaps.push(`${name}: ${got === undefined || got.state === 'ok' ? empty : GONE[got.state]}.`);
  };

  /** THE ONE BAR BUILDER: every lane draws through it, so a length and a readout are always cut to the task's own span. */
  const make = (
    key: string,
    label: string,
    tone: string,
    from: number,
    to: number,
    more: Partial<TimelineBar> = {},
  ): TimelineBar | undefined => {
    const a = clamp(from);
    const b = clamp(to);
    if (b <= a) return undefined;
    return {
      key,
      from: a,
      to: b,
      label,
      tone,
      readout: `${label} · ${durationText(b - a)} · ${clock(start + a)} to ${clock(start + b)}`,
      ...more,
    };
  };
  const lane = (
    key: string,
    label: string,
    bars: readonly (TimelineBar | undefined)[],
    more: Partial<TimelineLane> = {},
  ) => {
    const drawn = bars.filter((bar): bar is TimelineBar => bar !== undefined);
    if (drawn.length > 0) lanes.push({ key, label, bars: drawn, ...more });
    return drawn.length > 0;
  };

  // Stage ---------------------------------------------------------------------------------------------------------
  let segments: readonly LaneSegment[] = [];
  if (facts.history.state === 'ok') {
    segments = replayLanes(facts.history.value.events, { start, end, current: facts.laneId });
    const bars = segments.map((segment, index) => {
      const key = `stage:${String(index)}`;
      const part = partOf(segment.lane);
      if (part === null) notWaits.add(key);
      return make(key, laneWord(part), laneTone(part), segment.from, segment.to, {
        striped: isWait(part),
        ...(part === null ? { whole: true } : {}),
      });
    });
    if (!lane('stage', 'Stage', bars)) note('Stage', facts.history, 'none recorded');
    if (!facts.history.value.complete)
      gaps.push('Older moves are not shown: only the newest ten pages of history were read.');
  } else note('Stage', facts.history, 'none recorded');

  // Ferrets -------------------------------------------------------------------------------------------------------
  if (facts.ferrets.state === 'ok' && facts.history.state === 'ok') {
    const byId = new Map(facts.ferrets.value.map(ferret => [ferret.id, ferret] as const));
    let unread = 0;
    const bars = assignedSpans(facts.history.value.events, facts.assignee).flatMap((span, index) => {
      const ferret = byId.get(span.ferret);
      if (ferret === undefined) return []; // an older ferret: counted in `older`
      const alive = ferret.name !== null;
      // A ferret whose record could not be read has no known start or end: it is not drawn as running.
      const from = Math.max(span.from ?? ferret.startedAt ?? Number.NaN, ferret.startedAt ?? Number.NEGATIVE_INFINITY);
      const to = Math.min(span.to ?? Number.POSITIVE_INFINITY, ferret.endedAt ?? Number.POSITIVE_INFINITY);
      const open = to === Number.POSITIVE_INFINITY;
      if (Number.isNaN(from) || (open && (!alive || span.endUnknown === true))) {
        unread += 1;
        return [];
      }
      const key = `ferret:${span.ferret}:${String(index)}`;
      ferretOf.set(key, span.ferret);
      return [make(key, ferret.name ?? span.ferret, 'var(--viz-1)', from, open ? end : to)];
    });
    if (lane('ferrets', 'Ferrets', bars)) gaps.push("Helpers are in each ferret's Pack.");
    else note('Ferrets', undefined, 'none recorded');
    if (unread > 0)
      gaps.push(
        `Ferrets: ${plural(unread, 'ferret is', 'ferrets are')} not drawn, because ${unread === 1 ? 'its' : 'their'} start or end is not known.`,
      );
  } else note('Ferrets', facts.ferrets.state === 'ok' ? facts.history : facts.ferrets, 'none recorded');

  // Pull request --------------------------------------------------------------------------------------------------
  const unopened = facts.prs.filter(
    pr => pr.openedAt === null || (pr.state === 'closed' && pr.mergedAt === null),
  ).length;
  const prBars = facts.prs.flatMap(pr => {
    if (pr.openedAt === null || (pr.state === 'closed' && pr.mergedAt === null)) return [];
    const label = `PR ${String(pr.number)}${pr.mergedAt === null ? ' (open)' : ''}`;
    return [make(`pr:${String(pr.number)}`, label, 'var(--viz-2)', pr.openedAt, pr.mergedAt ?? facts.now)];
  });
  if (!lane('pr', 'Pull request', prBars, { short: 'PR' }))
    note('Pull request', undefined, facts.prs.length === 0 ? 'none linked' : 'opening time not known');
  else if (unopened > 0) gaps.push('Pull request: some opening or closing times are not known.');

  // CI ------------------------------------------------------------------------------------------------------------
  if (facts.ci.state === 'ok' && facts.ci.value.length > 0) {
    const bars = facts.ci.value.map(check =>
      make(`ci:${check.name}`, check.failed ? `✕ ${check.name}` : check.name, 'var(--viz-4)', check.from, check.to, {
        striped: true,
        failed: check.failed,
      }),
    );
    if (lane('ci', 'CI', bars, { title: 'CI (last version)' }))
      gaps.push('CI shows the last version only. Earlier runs are not kept.');
  } else note('CI', facts.ci, 'none recorded');

  // Reviews and questions ----------------------------------------------------------------------------------------
  const spans = (name: string, key: string, got: Got<readonly SpanFact[]>, tone: string): void => {
    const known = got.state === 'ok' ? got.value.filter(span => span.endUnknown !== true) : [];
    if (got.state === 'ok' && known.length < got.value.length) gaps.push(`${name}: some end times are not known.`);
    const bars = known.map(span => make(span.key, span.label, tone, span.from, span.to ?? end, { striped: true }));
    if (!lane(key, name, bars) && (got.state !== 'ok' || got.value.length === 0)) note(name, got, 'none recorded');
  };
  spans('Reviews', 'rounds', facts.rounds, 'var(--viz-5)');
  spans('Waiting for you', 'asks', facts.asks, 'var(--viz-6)');
  gaps.push(...facts.older);

  // Longest waits: every striped bar that is a recorded wait, cut to the task's span ----------------------------
  const waits = lanes
    .flatMap(each => each.bars.map(bar => ({ each, bar })))
    .filter(({ bar }) => bar.striped === true && !notWaits.has(bar.key))
    .map(
      ({ each, bar }): Wait => ({
        key: bar.key,
        title: bar.label,
        detail: `${each.key === 'stage' ? `Waiting in ${bar.label}` : each.label} · ${clock(start + bar.from)}`,
        ms: bar.to - bar.from,
        tone: bar.tone,
      }),
    )
    .sort((a, b) => b.ms - a.ms)
    .slice(0, 3);

  // Where it went: one row per lane it was in; they add up to the whole (Done is where it ended, so it is never in them) ---
  const totals = new Map<Part, number>();
  for (const segment of segments) {
    const part = partOf(segment.lane);
    totals.set(part, (totals.get(part) ?? 0) + (Math.min(segment.to, end) - segment.from));
  }
  const ordered = [...totals].filter(([, ms]) => ms > 0).sort((a, b) => b[1] - a[1]);
  const shares = sharesOf(ordered.map(([, ms]) => ms));
  const rows = ordered.map(
    ([id, ms], index): Row => ({
      key: id ?? 'unknown',
      word: laneWord(id),
      ms,
      share: shares[index] ?? 0,
      striped: isWait(id),
      tone: laneTone(id),
    }),
  );

  const age = durationText(end - start);
  const longest = ordered.find(([id]) => id !== null);
  const tail =
    longest === undefined
      ? ''
      : ` Longest${kind === 'open' ? ' so far' : ''}: ${durationText(longest[1])} in ${laneWord(longest[0])}.`;
  const lead = {
    merged: `${age} from task to merged.`,
    done: `${age} from task to done.`,
    dropped: `Dropped after ${age}.`,
    open: `Open for ${age}.`,
  }[kind];
  return {
    headline: lead + tail,
    rows,
    lanes,
    length,
    waits,
    missing: gaps.join(' '),
    ferretOf,
    formatAxis: offset => clockText(start + offset, across),
  };
}
