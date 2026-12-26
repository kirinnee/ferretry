import type { FerretId, StatePort } from '@ferretry/kernel/contract';
import { ACP_CHILDREN } from '../../contract/index.ts';

/**
 * How the runner tells ONE process from a later one that was given the same id, and ends a process group. It is the host's
 * (`./process-groups.ts`), so the ledger below stays pure over it and a test can hand it a world of its own.
 */
export interface ProcessGroups {
  /**
   * An opaque start mark of the live process `pid` (the same process always answers the same mark, another process never does),
   * or `undefined` when no such process lives, `pid` does not lead its own process group, or the platform cannot tell.
   */
  startOf(pid: number): Promise<string | undefined>;
  /** SIGKILL to the whole group `pid` leads. `false` when nothing was there to signal. */
  killGroup(pid: number): Promise<boolean>;
}

/**
 * THE CHILD LEDGER. Every agent child leads its own process group, and a daemon that is killed outright (SIGKILL, the OOM killer, a
 * power cut) runs no stop hook, so a child that keeps going after its stdin closes would outlive it, with a second one started for
 * the same ferret beside it. So each child is written down at spawn, as its pid and start mark, and the next daemon's boot ends
 * whatever is still there: a record whose process is gone, or is a different process now, is dropped and nothing is signalled.
 * Every failure to write or read is swallowed: a ledger that cannot be kept must never fail an agent's start.
 */
export class ChildLedger {
  constructor(
    private readonly state: StatePort,
    private readonly groups: ProcessGroups,
  ) {}

  /** Writes the child down. Without a start mark (no way to tell it later) nothing is written, so nothing is ever killed on a guess. */
  async record(ferret: FerretId, pid: number): Promise<void> {
    const start = await this.groups.startOf(pid).catch(() => undefined);
    if (start === undefined) return;
    await this.state.write(ACP_CHILDREN, { pid, start }, ferret).catch(() => undefined);
  }

  /** The child is reaped: its record goes, unless a newer child already replaced it. */
  async retire(ferret: FerretId, pid: number): Promise<void> {
    const read = await this.state.read(ACP_CHILDREN, ferret).catch(() => undefined);
    if (read === undefined || !read.ok || read.value === undefined || read.value.pid !== pid) return;
    await this.state.remove(ACP_CHILDREN, ferret).catch(() => undefined);
  }

  /** Ends every recorded child that is still the process that was recorded, and answers the ferrets whose agent that was. */
  async reap(keep: ReadonlySet<string> = new Set()): Promise<readonly FerretId[]> {
    const names = await this.state.list(ACP_CHILDREN).catch(() => [] as readonly string[]);
    const ended: FerretId[] = [];
    for (const name of names) {
      // A held agent with a run file is joined by the new daemon (or ended by that join, proved): never killed here.
      if (keep.has(name)) continue;
      const read = await this.state.read(ACP_CHILDREN, name).catch(() => undefined);
      if (read !== undefined && read.ok && read.value !== undefined) {
        const start = await this.groups.startOf(read.value.pid).catch(() => undefined);
        if (start === read.value.start && (await this.groups.killGroup(read.value.pid).catch(() => false)))
          ended.push(name as FerretId);
      }
      await this.state.remove(ACP_CHILDREN, name).catch(() => undefined);
    }
    return ended;
  }
}
