/**
 * WHAT THE CALLS VIEW SAYS, as words and numbers. Pure and total: one `TimeCalls` in, the headline, the lists and the notes out.
 * Calls shows what WORKED: a run that only waited (CI, a sleep, another ferret) is under "This ferret".
 *
 * Every CPU or memory number says "at least" (what a meter saw of a running process is a lower bound). A call without one says why
 * in a short word, never a blank and never 0.
 */
import type { CallRow, CommandGroup, TimeCalls, ToolRow } from '../../../contract/index.ts';
import { GROUP_LABELS } from '../commands/commands-model.ts';
import { formatDuration } from './format.ts';

/** How a group reads in "The slowest call took 21 min: a test run." */
const ONE_OF: Readonly<Record<CommandGroup, string>> = {
  test: 'a test run',
  typecheck: 'a type check',
  lint: 'a lint run',
  build: 'a build',
  install: 'an install',
  git: 'a git command',
  search: 'a search',
  read: 'a file read',
  ci: 'a wait for CI',
  sleep: 'a sleep',
  ferret: 'a wait for another ferret',
  'other-command': 'a command',
  tool: 'a tool call',
  mcp: 'an MCP call',
};

/** "1.2 GB": decimal units, one decimal under ten. */
export function bytesText(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes;
  let at = 0;
  while (value >= 1_000 && at < units.length - 1) {
    value /= 1_000;
    at += 1;
  }
  return `${at > 0 && value < 10 ? value.toFixed(1) : String(Math.round(value))} ${units[at]}`;
}

/** An MCP tool reads "server: tool" as Context shows it; any other tool is its own name. */
export function toolName(tool: string): string {
  const mcp = /^mcp__(.+?)__(.+)$/u.exec(tool);
  return mcp === null ? tool : `${mcp[1]}: ${mcp[2]}`;
}

/** A call shorter than a second says so: "0 s" reads as broken. */
export const callTime = (ms: number): string => (ms < 1_000 ? 'under 1 s' : formatDuration(ms));

export const groupLabel = (group: CommandGroup): string => GROUP_LABELS[group];

export function callsHeadline(calls: TimeCalls): string {
  const row = calls.slowest[0];
  if (row === undefined) return 'No call has a known time yet.';
  const what = row.group === 'mcp' ? `an MCP call, ${toolName(row.tool)}` : ONE_OF[row.group];
  const say = `the slowest call took ${callTime(row.ms)}: ${what}.`;
  return calls.status === 'partial' ? `Read so far: ${say}` : `${say[0]?.toUpperCase()}${say.slice(1)}`;
}

/** The heaviest commands, biggest first by CPU or by memory; only those the meter put numbers on. */
export const heaviestList = (calls: TimeCalls, by: 'cpu' | 'memory'): readonly CallRow[] =>
  [...calls.heaviest].sort((a, b) =>
    by === 'cpu'
      ? (b.reading?.cpuMs ?? 0) - (a.reading?.cpuMs ?? 0)
      : (b.reading?.peakBytes ?? 0) - (a.reading?.peakBytes ?? 0),
  );

const WHY = { together: 'shared', other: 'shared', short: 'too short', running: 'not measured' } as const;
const NO_COMMAND: ReadonlySet<CommandGroup> = new Set(['mcp', 'tool', 'read']);
const isNumbers = (found: CallRow['reading']): boolean =>
  found?.how === 'seen' && found.cpuMs !== null && found.peakBytes !== null;

/** The two cells of a call: numbers, or the short word that says why not ("–" for a call that runs no command). */
export function callCells(row: CallRow): { cpu: string; memory: string } {
  const found = row.reading;
  if (found !== null && found.how === 'seen' && found.cpuMs !== null && found.peakBytes !== null)
    return { cpu: `at least ${formatDuration(found.cpuMs)}`, memory: `at least ${bytesText(found.peakBytes)}` };
  const word =
    found === null
      ? NO_COMMAND.has(row.group)
        ? '–'
        : 'not measured'
      : found.why === null
        ? 'not measured'
        : WHY[found.why];
  return { cpu: word, memory: word };
}

/** A tool's two cells: its numbers, "not measured" for a shell tool with none, "–" for a tool that runs no command. */
export function toolCells(row: ToolRow): { cpu: string; memory: string; title: string | undefined } {
  if (row.cpuMs === null || row.peakBytes === null) {
    const word = row.shell ? 'not measured' : '–';
    return { cpu: word, memory: word, title: undefined };
  }
  const left = row.runsLeftOut > 0 ? ` ${String(row.runsLeftOut)} of its timed runs are not among them.` : '';
  return {
    cpu: `at least ${formatDuration(row.cpuMs)}`,
    memory: `at least ${bytesText(row.peakBytes)}`,
    title: `Over its ${String(row.read)} longest measured commands.${left}`,
  };
}

/**
 * The notes of the page, once, under everything: only what is true of what is listed. A word of a cell is explained only when a
 * cell says it ("too short", "shared") and "only commands" only when a call that is no command is listed.
 */
export function callNotes(calls: TimeCalls): readonly string[] {
  if (calls.meter.state !== 'on') return [calls.meter.why ?? 'CPU and memory are not measured here.'];
  const rows = [...calls.slowest, ...calls.heaviest];
  const cells = rows.map(callCells);
  const words = new Set(cells.flatMap(cell => [cell.cpu]));
  const numbers = rows.some(row => isNumbers(row.reading)) || calls.tools.some(tool => tool.cpuMs !== null);
  const rest = [
    rows.some(row => NO_COMMAND.has(row.group)) ? 'Only commands have CPU and memory.' : '',
    words.has('too short') ? 'Under about 10 seconds is too short to measure.' : '',
    words.has('shared') ? 'Shared: other work ran beside it, so its own use cannot be told.' : '',
  ].filter(line => line !== '');
  return [
    ...(numbers
      ? [
          'CPU time adds up all cores, so it can be more than the run time.',
          'Memory is the largest single process, at least.',
        ]
      : []),
    ...(rest.length === 0 ? [] : [rest.join(' ')]),
  ];
}

/** The closed line of "Slowest calls": how many calls and the slowest. */
export function slowestSummary(calls: TimeCalls): string {
  const row = calls.slowest[0];
  const count = `${String(calls.callsTotal)} ${calls.callsTotal === 1 ? 'call' : 'calls'}`;
  return row === undefined ? count : `${count}, the slowest took ${callTime(row.ms)}`;
}

/** The closed line of "Heaviest commands": the heaviest by CPU. */
export function heaviestSummary(calls: TimeCalls): string {
  const row = heaviestList(calls, 'cpu')[0];
  return row === undefined ? 'No command was measured.' : `Heaviest: ${groupLabel(row.group)}, ${callCells(row).cpu}`;
}

/** The closed line of "By tool": how many tools and which took the most time. */
export function toolsSummary(calls: TimeCalls): string {
  const top = [...calls.tools].sort((a, b) => (b.totalMs ?? 0) - (a.totalMs ?? 0))[0];
  return top === undefined
    ? 'No tool was called.'
    : `${String(calls.tools.length)} ${calls.tools.length === 1 ? 'tool' : 'tools'}, most time in ${toolName(top.tool)}`;
}
