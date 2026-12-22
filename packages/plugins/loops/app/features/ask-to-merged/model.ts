/**
 * WHAT THE "ASK TO MERGED" SECTION SAYS, worked out from what the reads brought back. Pure: no clock (`now` is a fact), no
 * network. Every figure is a recorded one: a read that was refused is "not available to you", one that failed "could not be
 * read", one nobody recorded "none recorded" or "not known". Nothing is guessed to fill a gap.
 */
import { type TaskEvent, type WorkLaneId, workLaneCategory, workLaneName } from '@ferretry/plugin-board/contract';
import type { TimelineBar, TimelineLane } from '@ferretry/app/ui';
import { clockText, durationText, sharesOf } from './format.ts';
import { type LaneSegment, assignedSpans, replayLanes } from './lanes.ts';

/** What one read brought back. */
export type Got<T> =
  | { readonly state: 'ok'; readonly value: T }
  | { readonly state: 'denied' }
  | { readonly state: 'failed' };

export interface FerretFact {
  readonly id: string;
  /** `null`: its record was not readable by this device. */
  readonly name: string | null;
  /** When it ended (`finishedAt`, else the time it stopped); `null` while it runs or when unknown. */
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
  readonly to: number | null;
}

export interface Facts {
  readonly now: number;
  readonly createdAt: number;
  /** Whether the history was read to its first event (at most ten pages are read). */
  readonly history: Got<{ readonly events: readonly TaskEvent[]; readonly complete: boolean }>;
  readonly ferrets: Got<readonly FerretFact[]>;
  readonly prs: readonly PrFact[];
  readonly ci: Got<readonly CheckFact[]>;
  readonly rounds: Got<readonly SpanFact[]>;
  readonly asks: Got<readonly SpanFact[]>;
}

export interface Row {
  readonly key: string;
  readonly word: string;
  readonly ms: number;
  readonly share: number;
  readonly striped: boolean;
  readonly tone: string;
}
export interface Wait {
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
  readonly startMs: number;
  readonly waits: readonly Wait[];
  /** One plain line under the chart: what is not drawn and why. */
  readonly missing: string;
  /** Bar key → the ferret it is the bar of (a tap offers a link to it). */
  readonly ferretOf: ReadonlyMap<string, string>;
  /** The older moves that were not read, said once. */
  readonly cutNote: string | null;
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
  parked: 'var(--pend)',
};
const UNKNOWN_TONE = 'var(--pend)';
const FERRET_TONE = 'var(--viz-1)';
const PR_TONE = 'var(--viz-2)';
const CI_TONE = 'var(--viz-4)';
const ROUND_TONE = 'var(--viz-5)';
const ASK_TONE = 'var(--viz-6)';

/** A lane is a wait unless a ferret is working in it: only the active lanes are solid. */
const isWait = (lane: WorkLaneId | null): boolean => lane === null || workLaneCategory(lane) !== 'active';
const laneWord = (lane: WorkLaneId | null): string => (lane === null ? 'Not known' : workLaneName(lane));

/** When the task ended: the merge of its last PR when every PR merged, else now. */
export const endOf = (facts: Pick<Facts, 'now' | 'prs'>): { readonly end: number; readonly merged: boolean } => {
  const merges = facts.prs.map(pr => pr.mergedAt);
  const merged = merges.length > 0 && merges.every(at => at !== null);
  return merged ? { end: Math.max(...(merges as number[])), merged } : { end: facts.now, merged };
};

const bar = (
  key: string,
  from: number,
  to: number,
  label: string,
  tone: string,
  readout: string,
  more: Partial<TimelineBar> = {},
): TimelineBar => ({ key, from, to: Math.max(to, from), label, tone, readout, ...more });

const GONE = {
  denied: 'not available to you',
  failed: 'could not be read',
} as const;

export function buildView(facts: Facts): View {
  const { end, merged } = endOf(facts);
  const start = Math.min(facts.createdAt, end);
  const length = Math.max(1, end - start);
  const across = new Date(start).toDateString() !== new Date(end).toDateString();
  const clock = (ms: number): string => clockText(ms, across);
  const clamp = (ms: number): number => Math.min(Math.max(ms, start), end) - start;
  const range = (from: number, to: number): string => `${clock(from)} to ${clock(to)}`;
  const gaps: string[] = [];
  const lanes: TimelineLane[] = [];
  const ferretOf = new Map<string, string>();
  const waits: Wait[] = [];
  const note = (name: string, got: Got<unknown> | undefined, empty: string): void => {
    gaps.push(`${name}: ${got === undefined || got.state === 'ok' ? empty : GONE[got.state]}.`);
  };

  // Stage ---------------------------------------------------------------------------------------------------------
  let segments: readonly LaneSegment[] = [];
  let cutNote: string | null = null;
  if (facts.history.state === 'ok') {
    const { events, complete } = facts.history.value;
    segments = replayLanes(events, { start, end });
    if (!complete) cutNote = 'Older moves are not shown: only the newest ten pages of history were read.';
    if (segments.length > 0)
      lanes.push({
        key: 'stage',
        label: 'Stage',
        bars: segments.map((segment, index) =>
          bar(
            `stage:${String(index)}`,
            segment.from - start,
            segment.to - start,
            laneWord(segment.lane),
            segment.lane === null ? UNKNOWN_TONE : LANE_TONE[segment.lane],
            `${laneWord(segment.lane)} · ${durationText(segment.to - segment.from)} · ${range(segment.from, segment.to)}`,
            { striped: isWait(segment.lane), ...(segment.lane === null ? { whole: true } : {}) },
          ),
        ),
      });
    else note('Stage', facts.history, 'none recorded');
    if (segments.length > 0)
      for (const [index, segment] of segments.entries())
        if (isWait(segment.lane) && segment.lane !== null)
          waits.push({
            key: `stage:${String(index)}`,
            title: laneWord(segment.lane),
            detail: `Waiting in ${laneWord(segment.lane)} · ${clock(segment.from)}`,
            ms: segment.to - segment.from,
            tone: LANE_TONE[segment.lane],
          });
  } else note('Stage', facts.history, 'none recorded');

  // Ferrets -------------------------------------------------------------------------------------------------------
  if (facts.ferrets.state === 'ok' && facts.history.state === 'ok') {
    const byId = new Map(facts.ferrets.value.map(ferret => [ferret.id, ferret] as const));
    const bars: TimelineBar[] = [];
    for (const [index, span] of assignedSpans(facts.history.value.events).entries()) {
      const ferret = byId.get(span.ferret);
      // A ferret that was on several tasks is cut to the time it held THIS one, and to the time it lived.
      const to = Math.min(span.to ?? end, ferret?.endedAt ?? end, end);
      if (to <= start || span.from >= end) continue;
      const name = ferret?.name ?? span.ferret;
      const key = `ferret:${span.ferret}:${String(index)}`;
      ferretOf.set(key, span.ferret);
      bars.push(
        bar(
          key,
          clamp(span.from),
          to - start,
          name,
          FERRET_TONE,
          `${name} · ${durationText(to - Math.max(span.from, start))} · ${range(Math.max(span.from, start), to)}`,
        ),
      );
    }
    if (bars.length > 0) lanes.push({ key: 'ferrets', label: 'Ferrets', bars });
    else note('Ferrets', undefined, 'none recorded');
  } else note('Ferrets', facts.ferrets.state === 'ok' ? facts.history : facts.ferrets, 'none recorded');

  // Pull request --------------------------------------------------------------------------------------------------
  const prBars: TimelineBar[] = [];
  let unopened = 0;
  for (const pr of facts.prs) {
    const opened = pr.openedAt;
    const closedEarly = pr.state === 'closed' && pr.mergedAt === null;
    if (opened === null || closedEarly) {
      unopened += 1;
      continue;
    }
    const to = pr.mergedAt ?? facts.now;
    const label = `PR ${String(pr.number)}${pr.mergedAt === null ? ' (open)' : ''}`;
    prBars.push(
      bar(
        `pr:${String(pr.number)}`,
        clamp(opened),
        clamp(to),
        label,
        PR_TONE,
        `${label} · ${durationText(to - opened)} · ${range(Math.max(opened, start), Math.min(to, end))}`,
      ),
    );
  }
  if (prBars.length > 0) lanes.push({ key: 'pr', label: 'Pull request', short: 'PR', bars: prBars });
  else note('Pull request', undefined, facts.prs.length === 0 ? 'none linked' : 'opening time not known');
  if (unopened > 0 && prBars.length > 0) gaps.push('Pull request: some opening or closing times are not known.');

  // CI ------------------------------------------------------------------------------------------------------------
  if (facts.ci.state === 'ok' && facts.ci.value.length > 0) {
    const checks = facts.ci.value.filter(check => check.to > check.from);
    lanes.push({
      key: 'ci',
      label: 'CI',
      title: 'CI (last version)',
      bars: checks.map(check =>
        bar(
          `ci:${check.name}`,
          clamp(check.from),
          clamp(check.to),
          check.failed ? `✕ ${check.name}` : check.name,
          CI_TONE,
          `${check.name}${check.failed ? ' (failed)' : ''} · ${durationText(check.to - check.from)} · ${range(check.from, check.to)}`,
          { striped: true, failed: check.failed },
        ),
      ),
    });
    gaps.push('CI shows the last version only. Earlier runs are not kept.');
  } else note('CI', facts.ci, 'none recorded');

  // Reviews and questions ----------------------------------------------------------------------------------------
  const spans = (
    name: string,
    key: string,
    label: string,
    got: Got<readonly SpanFact[]>,
    tone: string,
    empty: string,
  ): void => {
    if (got.state !== 'ok' || got.value.length === 0) {
      note(name, got, empty);
      return;
    }
    lanes.push({
      key,
      label,
      bars: got.value.map(span => {
        const to = span.to ?? end;
        return bar(
          span.key,
          clamp(span.from),
          clamp(to),
          span.label,
          tone,
          `${span.label} · ${durationText(to - span.from)} · ${range(Math.max(span.from, start), Math.min(to, end))}`,
          { striped: true },
        );
      }),
    });
    for (const span of got.value)
      waits.push({
        key: span.key,
        title: span.label,
        detail: `${name} · ${clock(span.from)}`,
        ms: (span.to ?? end) - span.from,
        tone,
      });
  };
  spans('Reviews', 'rounds', 'Reviews', facts.rounds, ROUND_TONE, 'none recorded');
  spans('Waiting for you', 'asks', 'Waiting for you', facts.asks, ASK_TONE, 'none recorded');

  // Where it went -------------------------------------------------------------------------------------------------
  const totals = new Map<WorkLaneId | null, number>();
  for (const segment of segments)
    totals.set(segment.lane, (totals.get(segment.lane) ?? 0) + (segment.to - segment.from));
  const ordered = [...totals].sort((a, b) => b[1] - a[1]);
  const shares = sharesOf(ordered.map(([, ms]) => ms));
  const rows = ordered.map(
    ([lane, ms], index): Row => ({
      key: lane ?? 'unknown',
      word: laneWord(lane),
      ms,
      share: shares[index] ?? 0,
      striped: isWait(lane),
      tone: lane === null ? UNKNOWN_TONE : LANE_TONE[lane],
    }),
  );

  const age = durationText(end - start);
  const longest = ordered[0];
  const headline =
    longest === undefined
      ? `${merged ? `${age} from task to merged.` : `Open for ${age}.`}`
      : merged
        ? `${age} from task to merged. Longest: ${durationText(longest[1])} in ${laneWord(longest[0])}.`
        : `Open for ${age}. Longest so far: ${durationText(longest[1])} in ${laneWord(longest[0])}.`;

  const top = waits.sort((a, b) => b.ms - a.ms).slice(0, 3);
  return {
    headline,
    rows,
    lanes,
    length,
    startMs: start,
    waits: top,
    missing: gaps.join(' '),
    ferretOf,
    cutNote,
    formatAxis: offset => clockText(start + offset, across),
  };
}
