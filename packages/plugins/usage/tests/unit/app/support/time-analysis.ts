/** An invented ferret's time answer, shaped like the daemon's: a plan, a wait for the person, tests (one failed), a CI watch. */
import { FerretIdSchema } from '@ferretry/core-ferrets/contract';
import { type TimeAnalysis, TimeAnalysisSchema, type TimeSpan } from '../../../../contract/index.ts';

export const FERRET = FerretIdSchema.parse('f-mara');
export const START = Date.UTC(2026, 11, 20, 9, 0, 0);
const min = (minutes: number): number => Math.round(minutes * 60_000);

type Part = Omit<TimeSpan, 'from' | 'to'> & { readonly minutes: number };

const PARTS: readonly Part[] = [
  { kind: 'model', waiting: false, minutes: 4, turn: 1 },
  { kind: 'command', waiting: false, minutes: 1, tool: 'Read', target: 'time.ts', offset: 4_000 },
  { kind: 'model', waiting: false, minutes: 6, turn: 2 },
  { kind: 'you', waiting: true, minutes: 38 },
  { kind: 'model', waiting: false, minutes: 5, turn: 3 },
  { kind: 'build', waiting: false, minutes: 3.4, tool: 'Bash', target: 'bun', command: 'test', offset: 9_000 },
  { kind: 'model', waiting: false, minutes: 4, turn: 4 },
  { kind: 'build', waiting: false, minutes: 3.1, tool: 'Bash', target: 'bun', command: 'test', failed: true },
  { kind: 'model', waiting: false, minutes: 3, turn: 5 },
  { kind: 'ci', waiting: true, minutes: 26, tool: 'Bash', target: 'gh', command: 'ci' },
  { kind: 'model', waiting: false, minutes: 5, turn: 6 },
  { kind: 'command', waiting: false, minutes: 1.5, tool: 'Bash', target: 'git', command: 'git' },
  { kind: 'ci', waiting: true, minutes: 24, tool: 'Bash', target: 'gh', command: 'ci' },
  { kind: 'model', waiting: false, minutes: 1, turn: 7 },
];

/** Spans laid end to end from 0; totals add up to the wall, as the daemon promises. */
export const mainSpans = (): readonly TimeSpan[] => {
  let at = 0;
  return PARTS.map(({ minutes, ...part }) => {
    const span: TimeSpan = { ...part, from: at, to: at + min(minutes) };
    at = span.to;
    return span;
  });
};

const turnOf = (n: number, price: number, rebuilt: number) => ({
  n,
  from: min(n * 8),
  to: min(n * 8 + 4),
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

export const timeAnalysis = (patch: Partial<TimeAnalysis> = {}): TimeAnalysis => {
  const main = mainSpans();
  const wallMs = main.at(-1)?.to ?? 0;
  const totals = new Map<string, { kind: TimeSpan['kind']; waiting: boolean; ms: number }>();
  for (const span of main) {
    const key = `${span.kind}:${String(span.waiting)}`;
    const row = totals.get(key) ?? { kind: span.kind, waiting: span.waiting, ms: 0 };
    row.ms += span.to - span.from;
    totals.set(key, row);
  }
  const turns = [
    turnOf(1, 620_000, 0),
    turnOf(2, 910_000, 0),
    turnOf(3, 740_000, 280_000),
    turnOf(4, 1_080_000, 400_000),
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
    window: { from: 0, to: wallMs },
    totals: [...totals.values()].sort((a, b) => b.ms - a.ms),
    main,
    beside: [
      {
        kind: 'build',
        waiting: true,
        from: min(60),
        to: min(100),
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

/** A very long ferret as the daemon bounds it: 1,500 spans over about 20 hours (the shortest already folded) and 300 background commands. */
export const bigTimeAnalysis = (): TimeAnalysis => {
  const kinds = ['model', 'command', 'build', 'model', 'ci', 'model', 'command', 'you', 'sleep', 'ferret'] as const;
  let seed = 7;
  const next = (): number => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };
  let at = 0;
  const main: TimeSpan[] = Array.from({ length: 1_500 }, (_, index) => {
    const kind = kinds[index % kinds.length] ?? 'model';
    const waiting = kind === 'ci' || kind === 'you' || kind === 'sleep' || kind === 'ferret';
    const length = Math.round(waiting ? 90_000 + next() * 3_000_000 : 3_000 + next() * 120_000);
    const span: TimeSpan = {
      kind,
      waiting,
      from: at,
      to: at + length,
      ...(kind === 'model' ? { turn: Math.floor(index / 3) + 1 } : {}),
      ...(kind === 'command' ? { tool: 'Read', target: 'time.ts' } : {}),
      ...(kind === 'build'
        ? {
            tool: 'Bash',
            target: 'bun',
            command: 'test' as const,
            ...(index % 40 === 2 ? { failed: true as const } : {}),
          }
        : {}),
    };
    at += length;
    return span;
  });
  const wallMs = at;
  const totals = new Map<string, { kind: TimeSpan['kind']; waiting: boolean; ms: number }>();
  for (const span of main) {
    const key = `${span.kind}:${String(span.waiting)}`;
    const row = totals.get(key) ?? { kind: span.kind, waiting: span.waiting, ms: 0 };
    row.ms += span.to - span.from;
    totals.set(key, row);
  }
  const base = timeAnalysis();
  return TimeAnalysisSchema.parse({
    ...base,
    wallMs,
    window: { from: 0, to: wallMs },
    computedAt: new Date(START + wallMs + 60_000).toISOString(),
    totals: [...totals.values()].sort((a, b) => b.ms - a.ms),
    main,
    beside: Array.from({ length: 300 }, (_, index) => ({
      kind: 'build',
      waiting: false,
      from: Math.round((wallMs / 300) * index),
      to: Math.round((wallMs / 300) * index + 120_000 + next() * 600_000),
      tool: 'Bash',
      target: 'bun',
      command: 'build',
      endKnown: index % 7 !== 0,
    })),
    besideTotal: 300,
    longestWaits: main
      .filter(span => span.waiting)
      .sort((a, b) => b.to - b.from - (a.to - a.from))
      .slice(0, 10),
  });
};
