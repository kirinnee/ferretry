import type { HostFactsPort } from '@ferretry/kernel/contract';

interface ScopeTarget {
  readonly unit: string;
  readonly cgroup: string;
  readonly executable: string;
  readonly child: string;
  readonly memoryMiB: number;
}

interface ScopeProof {
  readonly pid: number;
  readonly path: string;
  readonly memoryMax: string;
  readonly swapMax: string;
}

/** Exactly one cgroup-v2 membership line, with only the kernel's optional final newline. */
function scopePath(cgroup: string): string | undefined {
  const record = /^0::(\/[^\r\n]*)\n?$/u.exec(cgroup);
  return record?.[0] === cgroup ? record[1] : undefined;
}

/** The trusted child is still waiting for its executable. Read its REAL host scope before releasing any plugin bytes. */
export class ScopeReadback {
  constructor(private readonly facts: Pick<HostFactsPort, 'procFile' | 'cgroupFile'>) {}

  async check(target: ScopeTarget): Promise<ScopeProof> {
    const path = scopePath(target.cgroup);
    if (path === undefined || !path.endsWith(`/${target.unit}`))
      throw new Error('the limited child is not in its expected user scope');
    const members = (await this.facts.cgroupFile(path, 'cgroup.procs')).trim().split(/\s+/u);
    let childPid: number | undefined;
    for (const member of members) {
      if (!/^[1-9][0-9]*$/u.test(member) || !Number.isSafeInteger(Number(member))) continue;
      const pid = Number(member);
      let command: string;
      try {
        command = await this.facts.procFile(pid, 'cmdline');
      } catch {
        continue;
      } // A trusted wrapper may already have exited; the actual waiting child must still be present.
      const args = command.split('\0');
      if (args[0] === target.executable && args.includes(target.child) && args.includes('--limits-scope')) {
        if (childPid !== undefined) throw new Error('more than one waiting limited child matches its real scope');
        childPid = pid;
      }
    }
    if (childPid === undefined) throw new Error('the waiting limited child was not found in its real scope');
    // Bind the readback to that child, not just to the name of a scope found earlier.
    const stillThere = (await this.facts.cgroupFile(path, 'cgroup.procs'))
      .trim()
      .split(/\s+/u)
      .includes(String(childPid));
    const current = scopePath(await this.facts.procFile(childPid, 'cgroup'));
    if (!stillThere || current !== path) throw new Error('the limited child changed scope while its caps were checked');
    // Caps are the last reads: the launcher repeats this entire check after approval and executable reads finish.
    const memoryMax = (await this.facts.cgroupFile(path, 'memory.max')).trim();
    const swapMax = (await this.facts.cgroupFile(path, 'memory.swap.max')).trim();
    if (memoryMax !== String(target.memoryMiB * 1024 * 1024) || swapMax !== '0')
      throw new Error('the requested plugin memory and swap caps are not effective in its real scope');
    return { pid: childPid, path, memoryMax, swapMax };
  }
}
