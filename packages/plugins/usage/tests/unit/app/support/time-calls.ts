/**
 * An invented Calls answer built from ONE list of runs, the way the daemon builds it: the slowest list, the heaviest list and the
 * table all come from the same runs, so one run's numbers are the same in each and the table's sums are the runs' sums.
 */
import {
  type CallRow,
  type CommandTree,
  type TimeCalls,
  TimeCallsSchema,
  type ToolRow,
} from '../../../../contract/index.ts';
import { FERRET } from './time-analysis.ts';

const min = (minutes: number): number => Math.round(minutes * 60_000);

export interface Run {
  readonly tool: string;
  readonly group: CallRow['group'];
  readonly at: number;
  readonly ms: number;
  readonly failed?: boolean;
  readonly reading?: CallRow['reading'];
}

const seen = (cpuMin: number, peak: number): CallRow['reading'] => ({
  how: 'seen',
  cpuMs: min(cpuMin),
  peakBytes: peak,
  why: null,
});
const shared = { how: 'shared', cpuMs: null, peakBytes: null, why: 'other' } as const;

const sec = (seconds: number): number => seconds * 1_000;
const node = (
  words: CommandTree['groups'][number]['nodes'][number]['words'],
  cpuS: number,
  seenMin: number,
  selfMin: number,
  peak: number | null,
  runs: number,
) => ({
  words,
  cpuMs: sec(cpuS),
  seenMs: min(seenMin),
  selfMs: min(selfMin),
  peakBytes: peak,
  runs,
});

/** Invented: 12 type checks of 48 min under direnv > bash > nix > bun (nix and direnv wait and evaluate; bun works), and 5 test runs. Made up, never a machine's. */
export const TREE: CommandTree = {
  groups: [
    {
      group: 'typecheck',
      runs: 12,
      wallMs: min(48),
      cpuMs: sec(1_460),
      away: 12,
      alone: [
        { word: 'bun', ms: min(31) },
        { word: 'nix', ms: min(8) },
        { word: 'direnv', ms: min(4) },
        { word: 'git', ms: min(2) },
        { word: 'bash', ms: min(1) },
      ],
      nodes: [
        node(['direnv'], 2, 47, 4, 40_000_000, 12),
        node(['direnv', 'bash'], 1, 46, 1, 30_000_000, 12),
        node(['direnv', 'bash', 'nix'], 38, 45, 8, 380_000_000, 12),
        node(['direnv', 'bash', 'nix', 'bun'], 1_300, 33, 31, 1_800_000_000, 12),
        node(['direnv', 'bash', 'nix', 'bun', 'short'], 90, 0, 0, null, 7),
        node(['direnv', 'bash', 'nix', 'git'], 6, 2, 2, 90_000_000, 9),
      ],
    },
    {
      group: 'test',
      runs: 5,
      wallMs: min(21),
      cpuMs: sec(2_400),
      away: 0,
      alone: [
        { word: 'bun', ms: min(18) },
        { word: 'bash', ms: min(1) },
        { word: 'git', ms: min(1) },
      ],
      nodes: [
        node(['bash'], 1, 20, 1, 20_000_000, 5),
        node(['bash', 'bun'], 2_300, 19, 18, 2_400_000_000, 5),
        node(['bash', 'bun', 'git'], 20, 1, 1, 60_000_000, 3),
      ],
    },
  ],
  unmeasured: 2,
  leftOut: 0,
  noEnd: 0,
};

export const RUNS: readonly Run[] = [
  { tool: 'Bash', group: 'test', at: min(10), ms: min(12), reading: seen(40, 1_200_000_000) },
  { tool: 'Bash', group: 'build', at: min(30), ms: min(3), reading: shared },
  { tool: 'Bash', group: 'typecheck', at: min(34), ms: min(2), failed: true, reading: seen(9, 2_900_000_000) },
  { tool: 'mcp__tracker__issue_read', group: 'mcp', at: min(40), ms: 2_000 },
  { tool: 'mcp__tracker__issue_read', group: 'mcp', at: min(41), ms: 900 },
  { tool: 'Read', group: 'read', at: min(42), ms: 400 },
];

const rowOf = (run: Run, at: number): CallRow => ({
  tool: run.tool,
  group: run.group,
  from: run.at,
  to: run.at + run.ms,
  ms: run.ms,
  failed: run.failed === true,
  offset: 100 + at * 100,
  reading: run.reading ?? null,
});

const toolOf = (tool: string, runs: readonly Run[]): ToolRow => {
  const times = runs.map(run => run.ms).sort((a, b) => a - b);
  const read = runs.flatMap(run => (run.reading?.how === 'seen' ? [run.reading] : []));
  return {
    tool,
    shell: tool === 'Bash',
    runsLeftOut: 0,
    calls: runs.length,
    failed: runs.filter(run => run.failed === true).length,
    endUnknown: 0,
    totalMs: times.reduce((sum, ms) => sum + ms, 0),
    medianMs: times[Math.floor((times.length - 1) / 2)] ?? null,
    slowestMs: times.at(-1) ?? null,
    cpuMs: read.length === 0 ? null : read.reduce((sum, row) => sum + (row.cpuMs ?? 0), 0),
    peakBytes: read.length === 0 ? null : Math.max(...read.map(row => row.peakBytes ?? 0)),
    read: read.length,
  };
};

export const timeCalls = (patch: Partial<TimeCalls> = {}, runs: readonly Run[] = RUNS): TimeCalls => {
  const byTime = runs.map(rowOf).sort((a, b) => b.ms - a.ms);
  const tools = [...new Set(runs.map(run => run.tool))]
    .map(tool =>
      toolOf(
        tool,
        runs.filter(run => run.tool === tool),
      ),
    )
    .sort((a, b) => b.totalMs - a.totalMs);
  return TimeCallsSchema.parse({
    v: 1,
    ferret: FERRET,
    computedAt: '2026-12-20T12:00:00.000Z',
    status: 'read',
    startedAt: '2026-12-20T09:00:00.000Z',
    live: false,
    slowest: byTime,
    heaviest: byTime
      .filter(row => row.reading?.how === 'seen')
      .sort((a, b) => (b.reading?.cpuMs ?? 0) - (a.reading?.cpuMs ?? 0)),
    tools,
    toolsTotal: tools.length,
    tree: { groups: [], unmeasured: 0, leftOut: 0, noEnd: 0 },
    callsTotal: runs.length,
    waited: 0,
    meter: { state: 'on' },
    ...patch,
  });
};
