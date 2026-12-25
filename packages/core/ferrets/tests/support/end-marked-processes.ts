import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

/** The one variable a test puts in the environment of everything it starts, so that grandchildren can be found again. */
const MARK_VARIABLE = 'FY_TEST_PROCESS_MARK';

/** A fresh mark for one test file: random, never a path or anything an environment already holds. */
export const newMark = (): string => randomUUID();

/** `base` (default: this process's) with the mark added. Bun's spawn does not read a later change of `process.env`, so every spawn passes this. */
export function markedEnvironment(
  mark: string,
  base: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const own: Record<string, string> = {};
  for (const [name, value] of Object.entries(base)) if (value !== undefined) own[name] = value;
  own[MARK_VARIABLE] = mark;
  return own;
}

/** Field 22 of `/proc/<pid>/stat` (when the process started), read after the LAST parenthesis; `undefined` when it cannot be read. */
function startOf(pid: number): string | undefined {
  try {
    const stat = readFileSync(`/proc/${String(pid)}/stat`, 'utf8');
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
  } catch {
    return undefined;
  }
}

/**
 * Ends every process whose environment holds the WHOLE entry `FY_TEST_PROCESS_MARK=<mark>`, by number read from `/proc` (never by a
 * pattern): the made-up trees of a test outlive the child the test holds when an inner shell is ended first, and a run under
 * `scripts/test/swept.sh` is red for each one left. A process's start time is read again right before its signal, so a number
 * that was handed to another process in between is left alone. Nothing of any environment is printed, not even on a failure.
 */
export function endMarkedProcesses(mark: string): void {
  const wanted = `${MARK_VARIABLE}=${mark}`;
  const found: { pid: number; start: string }[] = [];
  for (const entry of readdirSync('/proc')) {
    if (!/^[0-9]+$/u.test(entry)) continue;
    const pid = Number(entry);
    if (pid === process.pid) continue;
    try {
      if (!readFileSync(`/proc/${entry}/environ`, 'utf8').split('\0').includes(wanted)) continue;
      const start = startOf(pid);
      if (start !== undefined) found.push({ pid, start });
    } catch {
      // gone already, or not ours to read
    }
  }
  for (const { pid, start } of found) {
    if (startOf(pid) !== start) continue;
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // gone already
    }
  }
}
