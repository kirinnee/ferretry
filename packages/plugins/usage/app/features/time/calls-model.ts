/**
 * WHAT THE CALLS VIEW SAYS, as words and numbers. Pure and total: one `TimeCalls` in, the headline, the lists and the table out.
 *
 * Every CPU or memory number says "at least" (what a meter saw of a running process is a lower bound). A call with no number
 * is blank, never 0, and says why only where it is asked (the cell's own label) and once under the list.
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

const WHY_WORDS = {
  together: 'ran side by side with another call',
  other: 'other work ran beside it',
  running: 'went on after its call',
  short: 'too short to measure',
} as const;

/** "at least 1.2 GB": decimal units, one decimal under ten. */
export function bytesText(bytes: number): string {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  let value = bytes;
  let at = 0;
  while (value >= 1_000 && at < units.length - 1) {
    value /= 1_000;
    at += 1;
  }
  const fixed = at > 0 && value < 10 ? value.toFixed(1) : String(Math.round(value));
  return `${fixed} ${units[at]}`;
}

/** The server and tool of an MCP tool, as Context shows them; any other tool is its own name. */
export function toolName(tool: string): { readonly name: string; readonly server: string | null } {
  const mcp = /^mcp__(.+?)__(.+)$/u.exec(tool);
  return mcp === null ? { name: tool, server: null } : { name: mcp[2] as string, server: mcp[1] as string };
}

export const groupLabel = (group: CommandGroup): string => GROUP_LABELS[group];

/** The two numbers of a call, or `blank` with why (null when the meter said nothing at all). */
export function readingText(row: CallRow): { cpu: string; memory: string; why: string | null } {
  const found = row.reading;
  if (found === null || found.how !== 'seen' || found.cpuMs === null || found.peakBytes === null)
    return { cpu: '', memory: '', why: found?.why == null ? null : WHY_WORDS[found.why] };
  return {
    cpu: `at least ${formatDuration(found.cpuMs)}`,
    memory: `at least ${bytesText(found.peakBytes)}`,
    why: null,
  };
}

/** The slowest call that WORKED: a wait for CI or a sleep is not what slowed the work. */
export const slowestWorked = (calls: TimeCalls): CallRow | undefined => calls.slowest.find(row => !row.waiting);

export function callsHeadline(calls: TimeCalls): string {
  const row = slowestWorked(calls);
  if (row === undefined) return calls.callsTotal === 0 ? 'No call has ended yet.' : 'Nothing but waiting is listed.';
  const { name, server } = toolName(row.tool);
  const what =
    row.group === 'mcp' ? `an MCP call, ${name}${server === null ? '' : ` on ${server}`}` : ONE_OF[row.group];
  return `The slowest call took ${formatDuration(row.ms)}: ${what}.`;
}

/** The two lists: with waiting left out the page still has the slowest that worked, and "Without waiting" is on by default. */
export const slowestList = (calls: TimeCalls, withoutWaiting: boolean): readonly CallRow[] =>
  withoutWaiting ? calls.slowest.filter(row => !row.waiting) : calls.slowest;

/** Whether any listed call has no number: only then is the line about short and side-by-side commands worth saying. */
export const someBlank = (rows: readonly CallRow[]): boolean => rows.some(row => readingText(row).cpu === '');

export const BLANK_LINE =
  'Commands under about 10 seconds are too short to measure. Commands that ran side by side share one reading.';

/** A tool row's two numbers: blank when none of its runs has one, and a title that says what they are over. */
export function toolReading(row: ToolRow): { cpu: string; memory: string; title: string | undefined } {
  if (row.cpuMs === null || row.peakBytes === null) return { cpu: '', memory: '', title: undefined };
  const left =
    row.runsLeftOut > 0
      ? ` ${String(row.runsLeftOut)} of its timed runs are not among the longest 1,000 it is read over.`
      : '';
  return {
    cpu: `at least ${formatDuration(row.cpuMs)}`,
    memory: `at least ${bytesText(row.peakBytes)}`,
    title: `CPU added up and the largest memory over ${String(row.read)} commands with a reading.${left}`,
  };
}
