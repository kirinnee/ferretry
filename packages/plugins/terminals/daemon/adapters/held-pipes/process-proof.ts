import { readFile } from '../host/fs.ts';
import type { ProcessIncarnation } from '../../lib/protocol/process-incarnation.ts';
import { parseProcStat } from '../session/processes/process-tree.ts';
import type { ProcessProof } from './held-child.ts';

/**
 * WHAT PROVES A PID IS STILL THE PROCESS THAT WAS STARTED. The start mark (Linux: the kernel's start ticks, macOS: `ps`) tells one
 * process from a later one given the same pid. A process that ended but whose parent has not collected it (a zombie, which a
 * container's init may leave for ever) still has its mark, so it is also told by its state: an ended process is not the child.
 * Signals go only through here, one process at a time, and never throw.
 */
export class HostProcessProof implements ProcessProof {
  constructor(
    private readonly incarnation: Pick<ProcessIncarnation, 'startOf'>,
    private readonly signaller: (pid: number, signal: 'SIGTERM' | 'SIGKILL') => void,
    private readonly procRoot = '/proc',
  ) {}

  async startOf(pid: number): Promise<number | undefined> {
    const start = await this.incarnation.startOf(pid).catch(() => undefined);
    if (start === undefined) return undefined;
    const stat = await readFile(`${this.procRoot}/${pid}/stat`, 'utf8').catch(() => undefined);
    const state = stat === undefined ? undefined : parseProcStat(stat)?.state;
    return state === 'Z' || state === 'X' ? undefined : start;
  }

  signal(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void {
    try {
      this.signaller(pid, signal);
    } catch {
      // ended since it was proved: nothing to signal
    }
  }
}
