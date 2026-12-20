import { readFile } from '../host/fs.ts';
import { procStatStartTicks } from '../../lib/protocol/process-incarnation.ts';
import { parseProcStat } from '../session/processes/process-tree.ts';
import type { ProcessProof } from './held-child.ts';

/** A single readable proc stat proves both incarnation and liveness. No older mark substitutes for missing proof. */
export class HostProcessProof implements ProcessProof {
  constructor(private readonly procRoot = '/proc') {}
  async startOf(pid: number): Promise<number | undefined> {
    if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
    const stat = await readFile(`${this.procRoot}/${pid}/stat`, 'utf8').catch(() => undefined);
    if (stat === undefined) return undefined;
    const parsed = parseProcStat(stat);
    if (parsed === undefined || parsed.state === 'Z' || parsed.state === 'X') return undefined;
    return procStatStartTicks(stat);
  }
}
