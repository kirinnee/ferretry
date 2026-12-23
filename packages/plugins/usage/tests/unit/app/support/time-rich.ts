/**
 * A busy invented ferret for the renders and the page tests: 60 turns over three days with one 43-hour idle gap, reads, edits, tests
 * (some failed), type checks, git, CI waits, sleeps and commands left in the background. Deterministic: the same call gives the same
 * answer. Made-up data only, never a real machine's.
 */
import {
  type TimeAnalysis,
  TimeAnalysisSchema,
  type TimeBreakdownRow,
  type TimePack,
  TimePackSchema,
  type TimeSpan,
} from '../../../../contract/index.ts';
import { timeAnalysis } from './time-analysis.ts';
import { timePack } from './time-pack.ts';

const sec = (seconds: number): number => Math.round(seconds * 1_000);

/** A small deterministic generator, so the renders never change between runs. */
const seeded = (seed: number) => {
  let state = seed;
  return (below: number): number => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state % below;
  };
};

export function richSpans(): { readonly main: readonly TimeSpan[]; readonly wall: number } {
  const next = seeded(7);
  const main: TimeSpan[] = [];
  let at = 0;
  const add = (span: Omit<TimeSpan, 'from' | 'to'>, seconds: number): void => {
    main.push({ ...span, from: at, to: at + sec(seconds) });
    at += sec(seconds);
  };
  for (let turn = 1; turn <= 60; turn += 1) {
    add({ kind: 'model', waiting: false, turn }, 20 + next(100));
    const calls = 2 + next(5);
    for (let call = 0; call < calls; call += 1) {
      const pick = next(10);
      if (pick < 3)
        add(
          { kind: 'command', waiting: false, turn, tool: 'Read', target: `file-${String(next(14))}.ts` },
          1 + next(3),
        );
      else if (pick < 5)
        add(
          { kind: 'command', waiting: false, turn, tool: 'Edit', target: `file-${String(next(14))}.ts` },
          1 + next(4),
        );
      else if (pick < 6)
        add(
          {
            kind: 'build',
            waiting: false,
            turn,
            tool: 'Bash',
            target: 'bun',
            command: 'test',
            ...(next(5) === 0 ? { failed: true as const } : {}),
          },
          60 + next(300),
        );
      else if (pick < 7)
        add({ kind: 'build', waiting: false, turn, tool: 'Bash', target: 'tsc', command: 'typecheck' }, 40 + next(120));
      else if (pick < 8)
        add({ kind: 'command', waiting: false, turn, tool: 'Bash', target: 'git', command: 'git' }, 1 + next(5));
      else if (pick < 9) add({ kind: 'command', waiting: false, turn, tool: 'Grep', target: 'rg' }, 1 + next(3));
      else add({ kind: 'ci', waiting: true, turn, tool: 'Bash', target: 'gh', command: 'ci' }, 300 + next(1_200));
      add({ kind: 'model', waiting: false, turn }, 5 + next(25));
    }
    if (turn % 9 === 0)
      add({ kind: 'sleep', waiting: true, turn, tool: 'Bash', target: 'sleep', command: 'sleep' }, 120 + next(300));
    if (turn === 20) add({ kind: 'you', waiting: true }, 600);
    if (turn === 33) add({ kind: 'none', waiting: true }, 4_200);
    add({ kind: 'idle', waiting: true }, turn === 30 ? 43 * 3_600 : 120 + next(1_700));
  }
  return { main, wall: at };
}

/** The exact sum, from the same spans: one cell per (kind, waiting, command, tool, target). */
export const breakdownOfSpans = (spans: readonly TimeSpan[]): readonly TimeBreakdownRow[] => {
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

const START = Date.UTC(2026, 11, 19, 17, 0, 0);

export function richAnalysis(): TimeAnalysis {
  const { main, wall } = richSpans();
  const base = timeAnalysis();
  const totals = new Map<string, { kind: TimeSpan['kind']; waiting: boolean; ms: number }>();
  for (const span of main) {
    const key = `${span.kind}:${String(span.waiting)}`;
    const row = totals.get(key) ?? { kind: span.kind, waiting: span.waiting, ms: 0 };
    row.ms += span.to - span.from;
    totals.set(key, row);
  }
  return TimeAnalysisSchema.parse({
    ...base,
    computedAt: new Date(START + wall + 60_000).toISOString(),
    startedAt: new Date(START).toISOString(),
    wallMs: wall,
    window: { from: 0, to: wall },
    totals: [...totals.values()].sort((a, b) => b.ms - a.ms),
    breakdown: breakdownOfSpans(main),
    main,
    beside: [
      {
        kind: 'build',
        waiting: true,
        from: sec(9_000),
        to: sec(9_900),
        tool: 'Bash',
        target: 'bun',
        command: 'build',
        endKnown: true,
      },
      {
        kind: 'build',
        waiting: true,
        from: sec(9_300),
        to: sec(9_500),
        tool: 'Bash',
        target: 'bun',
        command: 'test',
        endKnown: false,
      },
      {
        kind: 'sleep',
        waiting: true,
        from: sec(60_000),
        to: sec(60_600),
        tool: 'Bash',
        target: 'sleep',
        command: 'sleep',
        endKnown: true,
      },
    ],
    besideTotal: 3,
    longestWaits: main
      .filter(span => span.waiting)
      .sort((a, b) => b.to - b.from - (a.to - a.from))
      .slice(0, 10),
  });
}

/** A pack whose lanes each carry a share of the busy ferret's exact sum. */
export function richPack(): TimePack {
  const base = timePack();
  const rows = breakdownOfSpans(richSpans().main);
  return TimePackSchema.parse({
    ...base,
    lanes: base.lanes.map((lane, index) => ({
      ...lane,
      breakdown: rows
        .filter((_, at) => at % (index + 1) === 0 || index === 0)
        .slice(0, 30)
        .map(row => ({
          ...row,
          ms: Math.max(1, Math.round(row.ms / (index + 2))),
          count: Math.max(1, Math.round(row.count / (index + 2))),
        })),
    })),
  });
}
