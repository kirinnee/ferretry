import type { HostFactsPort } from '@ferretry/kernel/contract';
import { isWithinDirectory } from '../../lib/worktrees/policy.ts';

/** Readable process cwd adds a hold. Unreadable pids give no opinion; Ferrets and terminal proofs still apply. */
export async function worktreeProcessInUse(facts: HostFactsPort, folder: string): Promise<boolean | undefined> {
  try {
    if (facts.platform === 'darwin') return false;
    const pids = await facts.pids();
    for (const pid of pids) {
      const cwd = await facts.procWorkingDirectory(pid);
      if (cwd === undefined) continue;
      if (isWithinDirectory(folder, cwd)) return true;
    }
    return false;
  } catch {
    return undefined;
  }
}
