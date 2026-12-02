import { readFile } from 'node:fs/promises';
import type { ProcessGroups } from './children.ts';

/**
 * THE HOST'S PROCESS GROUPS (a per-file `banned-globals` exemption: it reads the machine's process table and signals a group, which
 * no kernel port offers). It reads only a pid's own start mark and group, and signals only a group whose leader a caller has just
 * proved is the recorded process.
 *
 * Linux reads `/proc/<pid>/stat` (start time in clock ticks, exact per process). macOS has no `/proc`, so it asks the absolute
 * system `ps` with an empty environment (`lstart`, to the second: a pid reused inside the same second needs ~99,000 launches in it).
 * A process that does not lead its own group (`pgrp` or `pgid` is not its pid) answers nothing: it is not a child this runner made.
 */
const PS = '/bin/ps';
const PS_TIMEOUT_MS = 10_000;

/** `/proc/<pid>/stat`'s start time and group, read after the command's closing `)` (the command may hold spaces and parentheses). */
export const parseProcStat = (stat: string): { readonly group: number; readonly ticks: string } | undefined => {
  const fields = stat
    .slice(stat.lastIndexOf(')') + 1)
    .trim()
    .split(/\s+/u);
  // After the command: state(3) ppid(4) pgrp(5) ... starttime(22): index 0 is field 3.
  const group = Number(fields[2]);
  const ticks = fields[19];
  return Number.isSafeInteger(group) && ticks !== undefined && /^\d+$/u.test(ticks) ? { group, ticks } : undefined;
};

/** `ps -o pgid=,lstart=` for one pid: the group and the start text. */
export const parsePs = (out: string): { readonly group: number; readonly started: string } | undefined => {
  const match = /^\s*(\d+)\s+(\S.*\S)\s*$/u.exec(out);
  return match === null ? undefined : { group: Number(match[1]), started: match[2] as string };
};

const psOutput = async (pid: number): Promise<string | undefined> => {
  const child = Bun.spawn([PS, '-o', 'pgid=,lstart=', '-p', String(pid)], {
    env: { LC_ALL: 'C', TZ: 'UTC0' },
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'ignore',
  });
  const timer = setTimeout(() => child.kill(), PS_TIMEOUT_MS);
  try {
    const [stdout, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
    return code === 0 ? stdout : undefined;
  } finally {
    clearTimeout(timer);
  }
};

export function hostProcessGroups(platform: string = process.platform): ProcessGroups {
  const valid = (pid: number): boolean => Number.isSafeInteger(pid) && pid > 1;
  return {
    async startOf(pid) {
      if (!valid(pid)) return undefined;
      try {
        if (platform === 'linux') {
          const stat = parseProcStat(await readFile(`/proc/${pid}/stat`, 'utf8'));
          return stat !== undefined && stat.group === pid ? `linux:${stat.ticks}` : undefined;
        }
        if (platform === 'darwin') {
          const out = await psOutput(pid);
          const read = out === undefined ? undefined : parsePs(out);
          return read !== undefined && read.group === pid ? `darwin:${read.started}` : undefined;
        }
      } catch {
        return undefined;
      }
      return undefined;
    },
    async killGroup(pid) {
      if (!valid(pid)) return false;
      try {
        process.kill(-pid, 'SIGKILL');
        return true;
      } catch {
        return false;
      }
    },
  };
}
