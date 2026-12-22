import type { FerretId } from '@ferretry/core-ferrets/contract';
import {
  TIME_LIMITS,
  type TimeAnalysis,
  type TimeBeside,
  type TimeSpan,
  type TimeTurn,
} from '../../../contract/index.ts';
import type { FoldSnapshot } from '../context/fold-state.ts';
import { breakdownRows } from './breakdown.ts';
import { type BesideRow, splitTotalKey, type TimeFold } from './fold.ts';
import { foldSpans, isWaitingKind, type Span } from './spans.ts';

/** How many pieces the window is cut into at most: a span narrower than one of them is folded with its neighbours. */
const WINDOW_PIECES = 1_500;

/** What Context's fold says of the same ferret: the cost, and the sentence for a read that is not whole. */
export interface CostRead {
  readonly fold: FoldSnapshot;
  readonly status: 'read' | 'partial' | 'unreadable';
  readonly note: string | undefined;
  /** The read was cut by a limit or a pause that a later request can lift (not a permanent doubt of Context's own). */
  readonly transient?: boolean;
}

export interface TimeWindow {
  readonly from?: number;
  readonly to?: number;
}

const toSpan = (span: Span, startedAt: number): TimeSpan => ({
  kind: span.kind,
  waiting: span.waiting,
  from: span.from - startedAt,
  to: span.to - startedAt,
  ...(span.turn === undefined ? {} : { turn: span.turn }),
  ...(span.tool === undefined ? {} : { tool: span.tool }),
  ...(span.target === undefined ? {} : { target: span.target }),
  ...(span.command === undefined ? {} : { command: span.command }),
  ...(span.failed === undefined ? {} : { failed: span.failed }),
  ...(span.failures === undefined ? {} : { failures: span.failures }),
  ...(span.folded === undefined ? {} : { folded: span.folded }),
  ...(span.offset === undefined ? {} : { offset: span.offset }),
});

/** The part of `span` inside [from, to) (absolute times); the caller has already kept only spans that touch it. */
const clipped = (span: Span, from: number, to: number): Span => ({
  ...span,
  from: Math.max(span.from, from),
  to: Math.min(span.to, to),
});

function besideOf(row: BesideRow, startedAt: number): TimeBeside {
  return {
    ...toSpan(
      {
        kind: row.kind,
        waiting: isWaitingKind(row.kind),
        from: row.from,
        to: row.to,
        turn: row.turn,
        tool: row.tool,
        ...(row.target === undefined ? {} : { target: row.target }),
        ...(row.command === undefined ? {} : { command: row.command }),
        ...(row.failed === undefined ? {} : { failed: row.failed }),
        offset: row.offset,
      },
      startedAt,
    ),
    endKnown: row.endKnown,
  };
}

const COST_PARTIAL = " The cost covers only some of the turn's calls.";

/** The turns that touch the window, uncut. */
function turnsOf(snapshot: FoldSnapshot, startedAt: number, from: number, to: number): TimeTurn[] {
  const touching = snapshot.turns.filter(turn => turn.endAt >= from && turn.startAt <= to);
  return touching.slice(-TIME_LIMITS.turns).map(turn => {
    const unpriced = turn.calls > 0 && turn.unpricedCalls === turn.calls;
    const from = Math.max(0, turn.startAt - startedAt);
    return {
      n: turn.n,
      from,
      to: Math.max(from, turn.endAt - startedAt),
      calls: turn.calls,
      model: turn.lastModel ?? null,
      usdMicros: unpriced ? null : turn.costMicros,
      parts: unpriced ? null : turn.parts,
      ...(turn.unpricedCalls === 0
        ? {}
        : { why: `${turn.costWhy ?? 'Some calls have no price.'}${unpriced ? '' : COST_PARTIAL}` }),
    };
  });
}

/**
 * One answer from a fold that has been carried to its end (`finishedTime`) and Context's fold of the same ferret. `window` is the
 * part of the timeline to draw; the totals, the longest waits and the cost always cover all of it.
 */
export function assembleTime(input: {
  readonly ferret: FerretId;
  readonly fold: TimeFold;
  readonly live: boolean;
  readonly helpers: number;
  readonly now: number;
  readonly window: TimeWindow;
  readonly status: TimeAnalysis['status'];
  readonly note: string | undefined;
  readonly cost: CostRead | undefined;
  readonly computedAt: TimeAnalysis['computedAt'];
  /** The exact sum by what the ferret did is sent only when asked. */
  readonly breakdown?: boolean;
}): TimeAnalysis {
  const { fold } = input;
  const startedAt = fold.startedAt;
  const wall = startedAt === undefined || fold.clock === undefined ? 0 : fold.clock - startedAt;
  const base = startedAt ?? 0;
  const from = Math.min(Math.max(0, input.window.from ?? 0), wall);
  const to = Math.min(Math.max(from, input.window.to ?? wall), wall);
  const piece = Math.max(1, Math.ceil((to - from) / WINDOW_PIECES));
  // Every span that touches the window comes back UNCUT (its true from, to and length): the chart clips. Only the totals are cut.
  const touching = fold.spans.filter(span => span.to > base + from && span.from < base + to);
  const main = foldSpans(touching, piece, TIME_LIMITS.spans, false).map(span => toSpan(span, base));
  const beside = fold.closedBeside
    .filter(row => row.to > base + from && row.from < base + to)
    .sort((a, b) => b.to - b.from - (a.to - a.from) || a.from - b.from)
    .slice(0, TIME_LIMITS.beside)
    .sort((a, b) => a.from - b.from)
    .map(row => besideOf(row, base));
  const longestWaits = fold.longest.slice(0, TIME_LIMITS.longestWaits).map(span => toSpan(span, base));
  // The whole timeline's totals are exact; a window's are the spans' parts inside it, which add up to the window.
  const kept: Record<string, number> =
    from === 0 && to === wall
      ? fold.totals
      : touching.reduce<Record<string, number>>((sum, span) => {
          const part = clipped(span, base + from, base + to);
          const key = `${part.kind}|${part.waiting ? 1 : 0}`;
          sum[key] = (sum[key] ?? 0) + (part.to - part.from);
          return sum;
        }, {});
  const totals = Object.entries(kept)
    .map(([key, ms]) => ({ ...splitTotalKey(key), ms }))
    .filter(row => row.ms > 0)
    .sort((a, b) => b.ms - a.ms || a.kind.localeCompare(b.kind));
  const costFold = input.cost?.fold;
  const costStatus = input.cost?.status ?? 'unreadable';
  // Context keeps only its newest turns; the totals still count the rest, and the answer says so.
  const turnsCut = costFold !== undefined && costFold.totals.turns > costFold.turns.length;
  const cut = [
    ...(input.status === 'read' ? [] : (['time'] as const)),
    ...(costStatus === 'read' ? [] : (['cost'] as const)),
    ...(turnsCut ? (['turns'] as const) : []),
  ];
  const notes = [
    input.note,
    input.cost?.note,
    turnsCut
      ? `Only the newest ${String(costFold?.turns.length)} of ${String(costFold?.totals.turns)} turns are listed; the totals count all of them.`
      : undefined,
  ].filter((note): note is string => note !== undefined);
  // An unknown cost is never shown as $0.00: whatever left it short (unpriced calls, a read that stopped, Context's own
  // accounting doubt) is said here.
  const costDoubts = [
    costFold !== undefined && costFold.totals.unpricedCalls > 0 ? costFold.totals.costWhy : undefined,
    costStatus === 'read' ? undefined : (input.cost?.note ?? 'The cost covers only part of the transcript.'),
  ].filter((why): why is string => why !== undefined);
  return {
    v: 1,
    ferret: input.ferret,
    computedAt: input.computedAt,
    status: input.status === 'unreadable' ? 'unreadable' : cut.length === 0 ? 'read' : 'partial',
    cut,
    ...(notes.length === 0 ? {} : { note: notes.join(' ') }),
    startedAt: startedAt === undefined ? null : (new Date(startedAt).toISOString() as TimeAnalysis['startedAt']),
    wallMs: wall,
    live: input.live,
    helpers: input.helpers,
    window: { from, to },
    totals,
    ...(input.breakdown === true ? { breakdown: breakdownRows(fold.breakdown) } : {}),
    main,
    beside,
    besideTotal: fold.besideTotal,
    longestWaits,
    turns:
      costFold === undefined || startedAt === undefined ? [] : turnsOf(costFold, startedAt, base + from, base + to),
    turnsTotal: costFold?.totals.turns ?? 0,
    cost:
      costFold === undefined
        ? {
            usdMicros: 0,
            parts: { cached: 0, rebuilt: 0, fresh: 0, output: 0 },
            unpricedCalls: 0,
            why: input.cost?.note ?? 'Context could not read this ferret, so its cost is not known.',
          }
        : {
            usdMicros: costFold.totals.costMicros,
            parts: costFold.totals.parts,
            unpricedCalls: costFold.totals.unpricedCalls,
            ...(costDoubts.length === 0 ? {} : { why: costDoubts.join(' ') }),
          },
  };
}
