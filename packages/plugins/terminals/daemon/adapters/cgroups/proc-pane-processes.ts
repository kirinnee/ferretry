import { join } from 'node:path';
import { readFile } from '../host/fs.ts';
import { procStatStartTicks } from '../../lib/protocol/process-incarnation.ts';
import type { PaneProcess, PaneProcessPort } from '../../lib/cgroups/pane-placement.ts';
import { parseProcStat } from '../session/processes/process-tree.ts';

/**
 * What the kernel says of the processes a pane's look needs: who a process's parent is, when it started, and which processes a
 * cgroup holds. Overridable roots only so a test can point the reader at a fixture tree instead of the live kernel.
 */
export class ProcPaneProcesses implements PaneProcessPort {
  constructor(
    private readonly procRoot = '/proc',
    private readonly cgroupRoot = '/sys/fs/cgroup',
  ) {}

  async members(cgroup: string): Promise<readonly number[]> {
    // A cgroup path from the kernel starts with `/` and never holds `..`: anything else is not read.
    if (!cgroup.startsWith('/') || cgroup.split('/').includes('..')) return [];
    const text = await readFile(join(this.cgroupRoot, cgroup, 'cgroup.procs'), 'utf8').catch(() => '');
    return text
      .split('\n')
      .map(line => Number(line.trim()))
      .filter(pid => Number.isSafeInteger(pid) && pid > 1);
  }

  async identity(pid: number): Promise<PaneProcess | undefined> {
    if (!Number.isSafeInteger(pid) || pid < 1) return undefined;
    const stat = await readFile(join(this.procRoot, String(pid), 'stat'), 'utf8').catch(() => undefined);
    if (stat === undefined) return undefined;
    const parsed = parseProcStat(stat);
    const start = procStatStartTicks(stat);
    if (parsed === undefined || start === undefined || ['Z', 'X'].includes(parsed.state)) return undefined;
    // The program name is read apart: a process that ended between the two reads is gone, never "a wrapper".
    const comm = await readFile(join(this.procRoot, String(pid), 'comm'), 'utf8').catch(() => undefined);
    if (comm === undefined) return undefined;
    return { ppid: parsed.ppid, start: String(start), comm: comm.trim() };
  }
}
