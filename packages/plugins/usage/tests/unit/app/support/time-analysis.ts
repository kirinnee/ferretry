/** An invented ferret's time answer, shaped like the daemon's: a plan, a wait for the person, tests (one failed), a CI watch. */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import {
  type TimeAnalysis,
  TimeAnalysisSchema,
  type TimeBreakdownRow,
  type TimeSpan,
} from '../../../../contract/index.ts';

export const FERRET = FerretIdSchema.parse('f-mara');
const START = Date.UTC(2026, 11, 20, 9, 0, 0);
const min = (minutes: number): number => Math.round(minutes * 60_000);

type Part = Omit<TimeSpan, 'from' | 'to'> & { readonly minutes: number };

const PARTS: readonly Part[] = [
  { kind: 'model', waiting: false, minutes: 4, turn: 1 },
  { kind: 'command', waiting: false, minutes: 1, tool: 'Read', target: 'time.ts', offset: 4_000, turn: 1 },
  { kind: 'model', waiting: false, minutes: 6, turn: 2 },
  { kind: 'you', waiting: true, minutes: 38 },
  { kind: 'model', waiting: false, minutes: 5, turn: 3 },
  { kind: 'build', waiting: false, minutes: 3.4, tool: 'Bash', target: 'bun', command: 'test', offset: 9_000, turn: 3 },
  { kind: 'model', waiting: false, minutes: 4, turn: 4 },
  { kind: 'build', waiting: false, minutes: 3.1, tool: 'Bash', target: 'bun', command: 'test', failed: true, turn: 4 },
  { kind: 'model', waiting: false, minutes: 3, turn: 5 },
  { kind: 'ci', waiting: true, minutes: 26, tool: 'Bash', target: 'gh', command: 'ci', turn: 5 },
  { kind: 'model', waiting: false, minutes: 5, turn: 6 },
  { kind: 'command', waiting: false, minutes: 1.5, tool: 'Bash', target: 'git', command: 'git', turn: 6 },
  { kind: 'ci', waiting: true, minutes: 24, tool: 'Bash', target: 'gh', command: 'ci', turn: 6 },
  { kind: 'model', waiting: false, minutes: 1, turn: 7 },
];

/** Spans laid end to end from 0; totals add up to the wall, as the daemon promises. */
const mainSpans = (lead: readonly Part[]): readonly TimeSpan[] => {
  let at = 0;
  return [...lead, ...PARTS].map(({ minutes, ...part }) => {
    const span: TimeSpan = { ...part, from: at, to: at + min(minutes) };
    at = span.to;
    return span;
  });
};

/** The exact sum the daemon keeps, from the same spans: one cell per (kind, waiting, command, tool, target). */
const breakdownOf = (spans: readonly TimeSpan[]): TimeAnalysis['breakdown'] => {
  const cells = new Map<string, TimeBreakdownRow>();
  for (const span of spans) {
    const key = [span.kind, span.waiting, span.command, span.tool, span.target].join('|');
    const cell = cells.get(key) ?? {
      kind: span.kind,
      waiting: span.waiting,
      ...(span.command === undefined ? {} : { command: span.command }),
      ...(span.tool === undefined ? {} : { tool: span.tool }),
      ...(span.target === undefined ? {} : { target: span.target }),
      ms: 0,
      count: 0,
    };
    cells.set(key, { ...cell, ms: cell.ms + span.to - span.from, count: cell.count + 1 });
  }
  return [...cells.values()].sort((a, b) => b.ms - a.ms);
};

const turnOf = (n: number, price: number, rebuilt: number, shift: number) => ({
  n,
  from: shift + min(n * 8),
  to: shift + min(n * 8 + 4),
  calls: 3,
  model: 'claude-opus-4-5',
  usdMicros: price,
  parts: {
    cached: Math.round(price * 0.4),
    rebuilt,
    fresh: Math.round(price * 0.2),
    output: price - Math.round(price * 0.4) - rebuilt - Math.round(price * 0.2),
  },
});

/**
 * `lead` is time before the plan starts (a ferret that sat idle overnight): it is in `main`, in the totals and in the wall, and
 * everything after it moves by its length, so the picture adds up as the daemon's always does.
 */
export type { Part as TimeLeadPart };

export const timeAnalysis = (patch: Partial<TimeAnalysis> = {}, lead: readonly Part[] = []): TimeAnalysis => {
  const main = mainSpans(lead);
  const shift = lead.reduce((total, part) => total + min(part.minutes), 0);
  const wallMs = main.at(-1)?.to ?? 0;
  const totals = new Map<string, { kind: TimeSpan['kind']; waiting: boolean; ms: number }>();
  for (const span of main) {
    const key = `${span.kind}:${String(span.waiting)}`;
    const row = totals.get(key) ?? { kind: span.kind, waiting: span.waiting, ms: 0 };
    row.ms += span.to - span.from;
    totals.set(key, row);
  }
  const turns = [
    turnOf(1, 620_000, 0, shift),
    turnOf(2, 910_000, 0, shift),
    turnOf(3, 740_000, 280_000, shift),
    turnOf(4, 1_080_000, 400_000, shift),
  ];
  const sum = (pick: (turn: (typeof turns)[number]) => number): number =>
    turns.reduce((total, turn) => total + pick(turn), 0);
  return TimeAnalysisSchema.parse({
    v: 1,
    ferret: FERRET,
    computedAt: new Date(START + wallMs + 60_000).toISOString(),
    status: 'read',
    cut: [],
    startedAt: new Date(START).toISOString(),
    wallMs,
    live: false,
    helpers: 0,
    window: { from: 0, to: wallMs },
    totals: [...totals.values()].sort((a, b) => b.ms - a.ms),
    breakdown: breakdownOf(main),
    main,
    beside: [
      {
        kind: 'build',
        waiting: true,
        from: shift + min(60),
        to: shift + min(100),
        tool: 'Bash',
        target: 'bun',
        command: 'build',
        endKnown: false,
      },
    ],
    besideTotal: 1,
    longestWaits: main
      .filter(span => span.waiting)
      .sort((a, b) => b.to - b.from - (a.to - a.from))
      .slice(0, 10),
    turns,
    turnsTotal: turns.length,
    cost: {
      usdMicros: sum(turn => turn.usdMicros),
      parts: {
        cached: sum(turn => turn.parts.cached),
        rebuilt: sum(turn => turn.parts.rebuilt),
        fresh: sum(turn => turn.parts.fresh),
        output: sum(turn => turn.parts.output),
      },
      unpricedCalls: 0,
    },
    ...patch,
  });
};
