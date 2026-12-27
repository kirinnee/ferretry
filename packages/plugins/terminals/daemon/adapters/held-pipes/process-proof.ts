import { readFile } from '../host/fs.ts';
import { procStatStartTicks } from '../../lib/protocol/process-incarnation.ts';
import { parseProcStat } from '../session/processes/process-tree.ts';
import type { ProcessProof } from './held-child.ts';

type Proof = { kind: 'live'; start: number; group: number } | { kind: 'gone' } | { kind: 'unknown' };
/** A single readable proc stat proves incarnation and liveness. Missing permission or malformed data proves neither. */
export class HostProcessProof implements ProcessProof {
  constructor(private readonly procRoot = '/proc') {}
  async #read(pid: number): Promise<Proof> {
    if (!Number.isSafeInteger(pid) || pid <= 0) return { kind: 'unknown' };
    let stat: string;
    try {
      stat = await readFile(`${this.procRoot}/${pid}/stat`, 'utf8');
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return { kind: code === 'ENOENT' || code === 'ESRCH' ? 'gone' : 'unknown' };
    }
    const parsed = parseProcStat(stat);
    const start = procStatStartTicks(stat);
    if (parsed === undefined || start === undefined || !/^[RSDTtZXxKWPI]$/u.test(parsed.state))
      return { kind: 'unknown' };
    if (parsed.state === 'Z' || parsed.state === 'X' || parsed.state === 'x') return { kind: 'gone' };
    // Field 5 of the stat line (the third after the command name) is the process group.
    const group = Number(
      stat
        .slice(stat.lastIndexOf(')') + 1)
        .trim()
        .split(/\s+/u)[2],
    );
    return { kind: 'live', start, group };
  }
  async startOf(pid: number): Promise<number | undefined> {
    const proof = await this.#read(pid);
    return proof.kind === 'live' ? proof.start : undefined;
  }
  async gone(pid: number, start: number): Promise<boolean> {
    const proof = await this.#read(pid);
    return proof.kind === 'gone' || (proof.kind === 'live' && proof.start !== start);
  }
  /** The process is live, is the one that started at `start`, and leads its own process group (its group number is its pid). */
  async leadsGroup(pid: number, start: number): Promise<boolean> {
    const proof = await this.#read(pid);
    return proof.kind === 'live' && proof.start === start && proof.group === pid;
  }
}
